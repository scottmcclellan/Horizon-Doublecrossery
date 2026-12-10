import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as nodeModule from 'node:module';

// Parses every scripts/**/*.ts with the real TypeScript stripper so syntax errors (e.g. a comment broken across two lines
// leaving an unterminated string) are caught before they reach Studio. Other tests only read these files as text.
const strip = nodeModule.stripTypeScriptTypes;
const SKIP = typeof strip === 'function' ? false : 'node:module stripTypeScriptTypes is unavailable in this Node version';
const SCRIPTS = new URL('../scripts/', import.meta.url);

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

test('every scripts/**/*.ts parses', { skip: SKIP }, () => {
  const files = walk(SCRIPTS.pathname.replace(/^\/([A-Za-z]:)/, '$1').split('%20').join(' ')).sort();
  assert.ok(files.length > 0, 'found script files');
  const failures = [];
  for (const f of files) {
    try {
      strip(fs.readFileSync(f, 'utf8'), { mode: 'transform' });
    } catch (e) {
      failures.push(f + ': ' + String(e && e.message).split('\n')[0]);
    }
  }
  assert.deepEqual(failures, [], 'files that fail to parse:\n' + failures.join('\n'));
});

test('parse check has teeth: comment split over two lines with a lone quote throws', { skip: SKIP }, () => {
  const broken = "const a = 1;\n// a (no '\n' b).\nconst b = 2;\n";
  assert.throws(() => strip(broken, { mode: 'transform' }));
});
