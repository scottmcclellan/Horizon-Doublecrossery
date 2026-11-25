import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname, resolve, sep } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
// DC_CORE_DIR lets the suite be pointed at a fixture folder to prove violations are caught.
const coreDir = resolve(process.env.DC_CORE_DIR || join(here, '..', 'scripts', 'core'));

// Remove comments but keep string contents (import specifiers live in strings).
function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') i++;
    } else if (c === '/' && d === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') out += '\n'; i++; }
      i += 2;
    } else if (c === '"' || c === "'" || c === '`') {
      const q = c;
      out += c; i++;
      while (i < n && src[i] !== q) {
        if (src[i] === '\\') { out += src[i++]; }
        out += src[i++];
      }
      out += q; i++;
    } else { out += c; i++; }
  }
  return out;
}

function specifiersOf(code) {
  const out = [];
  const res = [
    /\b(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]/g,
  ];
  for (const re of res) { let m; while ((m = re.exec(code)) !== null) out.push(m[1]); }
  return out;
}

// Recursive: every .ts under coreDir, as '/'-separated paths relative to it.
function listTs(dir, prefix = '') {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...listTs(join(dir, e.name), prefix + e.name + '/'));
    else if (e.name.endsWith('.ts')) out.push(prefix + e.name);
  }
  return out;
}
const files = listTs(coreDir).sort();

test('scripts/core contains .ts files to check', () => {
  assert.ok(files.length > 0, `no .ts files in ${coreDir}`);
});

for (const name of files) {
  test(`${name} is pure and strip-types safe`, () => {
    const code = stripComments(readFileSync(join(coreDir, name), 'utf8'));
    for (const spec of specifiersOf(code)) {
      assert.ok(!/meta\/worlds/.test(spec), `imports '${spec}'`);
      assert.ok(!/\.json$/i.test(spec), `imports JSON '${spec}'`);
      if (spec.startsWith('.')) {
        const target = resolve(dirname(join(coreDir, name)), spec);
        assert.ok(target === coreDir || target.startsWith(coreDir + sep), `relative import '${spec}' leaves scripts/core`);
      } else {
        assert.fail(`imports non-relative module '${spec}'`);
      }
    }
    assert.ok(!/meta\/worlds/.test(code), 'mentions meta/worlds in code');
    assert.ok(!/^\s*(export\s+)?(declare\s+)?(const\s+)?enum\s/m.test(code), 'uses enum');
    assert.ok(!/^\s*(export\s+)?(declare\s+)?(namespace|module)\s+[\w.]+\s*\{/m.test(code), 'uses namespace');
    assert.ok(!/(^|[\s;{}])@[A-Za-z_]\w*(\.\w+)*\s*(\(|\r?\n|\s+(export|class|abstract|readonly|private|public|protected|static|get|set|async|[a-z_]\w*\s*[(:=;]))/m.test(code), 'uses a decorator');
    assert.ok(!/constructor\s*\([^)]*?(?:^|[(,])\s*(?:private|public|protected|readonly)\s+(?:readonly\s+)?\w+/m.test(code), 'uses a constructor parameter property');
    assert.ok(!/\bexport\s+type\s*\*/.test(code), 'uses `export type *`');
    assert.ok(!/\bstructuredClone\b/.test(code), 'uses structuredClone');
  });
}
