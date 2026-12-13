import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
const prefix = resolve(process.env.CACHE_WARMING_RUNTIME_NODE_MODULES ??
  '/home/coder/.local/pi-dev/node_modules');
const codingDir = join(prefix, '@earendil-works/pi-coding-agent');
const codingPackage = join(codingDir, 'package.json');
assert.equal(JSON.parse(await readFile(codingPackage, 'utf8')).version, '0.85.1');
assert.equal(process.env.PI_OFFLINE, '1', 'Run with the documented offline command');
const require = createRequire(codingPackage);
const { createJiti } = require('jiti');
const jiti = createJiti(import.meta.url, {
  fsCache: false, moduleCache: false,
  alias: {
    '@earendil-works/pi-coding-agent': join(codingDir, 'dist/index.js'),
  },
});
const directory = dirname(fileURLToPath(import.meta.url));
// moduleCache is off, so each jiti.import gives a separate module instance, as a reload does.
const loadDebugAgain = () => jiti.import(join(directory, '../extensions/warmup-debug.ts'));
for (const name of ['warmup-debug.test.ts', 'warmup-waiting.test.ts']) {
  const tests = await jiti.import(join(directory, name));
  await tests.runTests(loadDebugAgain);
}
