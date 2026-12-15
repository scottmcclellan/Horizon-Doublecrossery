import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Owner decisions 2026-12-07: sudden death is gone from this version, castles pay their owner when passed. Static checks on the
// player-facing text and on the HUD wiring (only Meta Horizon Studio compiles the scripts, so these read the source).

const root = new URL('../', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, root), 'utf8').split('\r\n').join('\n');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/(^|[^:'"`])\/\/.*$/, '$1')).join('\n');
const HUD = read('scripts/DcHud.ts');
const MENU_XAML = read('UI/DcMenu.xaml');
const HUD_XAML = read('UI/DcHud.xaml');

/** Core files that legitimately still hold the (optional, off) rule's code; everything else under scripts\ must not name it. */
const RULE_CODE = new Set(['rules.ts', 'ai.ts', 'data.ts', 'gameData.ts', 'types.ts', 'matchView.ts']);
const LITERAL_WITH_SUDDEN = /(['"`])((?:(?!\1)[^\n\\])*sudden(?!ly)(?:(?!\1)[^\n\\])*)\1/gi;
function tsFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(new URL(dir, root), { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...tsFiles(`${dir}${e.name}/`));
    else if (e.name.endsWith('.ts')) out.push(`${dir}${e.name}`);
  }
  return out;
}

test('no player-facing "sudden death" text anywhere in scripts or UI', () => {
  for (const f of tsFiles('scripts/')) {
    const base = f.split('/').pop();
    if (f.startsWith('scripts/core/') && !f.includes('/tutorial/') && RULE_CODE.has(base)) continue;
    const code = stripComments(read(f));
    // string literals only: config keys such as suddenDeath: false are code, and the retired item's id is the one allowed literal
    const lits = [...code.matchAll(LITERAL_WITH_SUDDEN)].map((m) => m[2]).filter((t) => t !== 'sudden-victory' && t !== 'suddenDeath');
    assert.deepEqual(lits, [], `${f}: string literals naming sudden death`);
  }
  for (const [n, x] of [['DcMenu.xaml', MENU_XAML], ['DcHud.xaml', HUD_XAML]]) assert.ok(!/sudden(?!ly)/i.test(x), `${n} names sudden death`);
});

test('DcHud no longer depends on the sudden-death end reason or the target in the view', () => {
  assert.ok(!HUD.includes("'suddenDeath'"));
  assert.ok(!HUD.includes('suddenDeathTarget'));
  assert.ok(HUD.includes("knockout: 'knockout'") && HUD.includes("rounds: 'the round limit'"));
});

test('How to play: castle income is explained, the win line is knockout or wealth at the round cap', () => {
  assert.ok(/passes or lands on your own castle, it pays you 1 gold/.test(MENU_XAML));
  assert.ok(/Win as the last one standing, or hold the most wealth/.test(MENU_XAML));
  assert.ok(/Castle \(3 gold\)/.test(MENU_XAML));
});

test('castle_income: a ticker line, a quiet own event (no popup), and the line names the amount', () => {
  assert.ok(/case 'castle_income':\s*\n\s*return you\(e\.seat\) \? `\+\$\{e\.amount\} gold from your castle`/.test(HUD));
  assert.ok(/const OWN_QUIET = new Set<string>\(\[[^\]]*'castle_income'[^\]]*\]\)/.test(HUD));
  // a rival's income is never a popup: involvesHuman is false for it (matchController.involves default is e.seat === h)
  assert.ok(!/castle_income/.test(read('scripts/core/matchController.ts').replace(/\/\*[\s\S]*?\*\//g, '')), 'no special-casing in involves(): the default (own seat) applies');
});

test('store: the tenth row is hidden by store9Show and every row index past the list is guarded', () => {
  assert.ok(/public store9Show: boolean = false;/.test(HUD));
  assert.ok(/vm\.store9Show = rows\[9\] !== undefined;/.test(HUD));
  assert.ok(/Visibility="\{Binding store9Show, Converter=\{StaticResource BoolToVis\}\}"/.test(HUD_XAML));
  // every rows[i] read in the store fill is optional-chained with a default
  const fill = HUD.split('\n').filter((l) => /rows\[\d\]/.test(l));
  assert.ok(fill.length >= 10);
  // a read is guarded when it is optional-chained or only compared with undefined (rows is typed Array<StoreRow | undefined>, so `rows[9] !== undefined` is a narrowing check, not a null dereference)
  for (const l of fill) {
    const bare = l.replace(/rows\[\d\]\?\./g, '').replace(/rows\[\d\] !== undefined/g, '');
    assert.ok(!/rows\[\d\]/.test(bare), `unguarded row index: ${l.trim().slice(0, 80)}`);
  }
});
