import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { buildSync } = require('esbuild');
const postcss = require('postcss');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('the shared component stylesheet bundles every semantic token it consumes', () => {
  const result = buildSync({ entryPoints: [path.join(root, 'src/ui/ui.css')], bundle: true, write: false, logLevel: 'silent' });
  const stylesheet = postcss.parse(result.outputFiles[0].text);
  const defined = new Set();
  stylesheet.walkDecls(declaration => {
    if (declaration.prop.startsWith('--mc-')) defined.add(declaration.prop);
  });
  for (const token of ['--mc-accent', '--mc-focus-ring', '--mc-space-4', '--mc-text', '--mc-surface']) {
    assert.ok(defined.has(token), `${token} must ship with the shared stylesheet`);
  }
  stylesheet.walkDecls(declaration => {
    for (const match of declaration.value.matchAll(/var\((--mc-[\w-]+)/g)) {
      assert.ok(defined.has(match[1]), `${declaration.prop} consumes missing ${match[1]}`);
    }
  });
});
