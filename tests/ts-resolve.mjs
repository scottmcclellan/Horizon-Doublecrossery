// Resolve/load hooks for the unit tests.
// - Extensionless relative imports (as used by scripts/core/*.ts) resolve to .ts, or to <dir>/index.ts.
// - JSON files inside the web game's source tree load as ES modules (default export), so the web
//   modules can be imported unchanged for parity tests.
// Run with: node --experimental-strip-types --import ./tests/ts-resolve.mjs --test
import { registerHooks } from 'node:module';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEFAULT_WEB_SRC = 'D:/ACode/MPGames/platform/games/doublecrossery/src';
const webSrc = (process.env.DC_WEB_SRC || DEFAULT_WEB_SRC).replace(/\\/g, '/').replace(/\/+$/, '');
const webPrefix = pathToFileURL(webSrc).href.toLowerCase() + '/';
const inWeb = (url) => typeof url === 'string' && url.toLowerCase().startsWith(webPrefix);

registerHooks({
  resolve(specifier, context, nextResolve) {
    const relative = specifier.startsWith('./') || specifier.startsWith('../');
    if (relative && !/\.[a-z0-9]+$/i.test(specifier)) {
      try {
        return nextResolve(specifier + '.ts', context);
      } catch (e) {
        // not a plain file: maybe a directory with index.ts
      }
      if (context.parentURL) {
        const p = fileURLToPath(new URL(specifier, context.parentURL));
        if (existsSync(p) && statSync(p).isDirectory()) return nextResolve(specifier + '/index.ts', context);
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.json') && inWeb(url)) {
      return { format: 'module', shortCircuit: true, source: 'export default ' + readFileSync(fileURLToPath(url), 'utf8') };
    }
    return nextLoad(url, context);
  },
});
