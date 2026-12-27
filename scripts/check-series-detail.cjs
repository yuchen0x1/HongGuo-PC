// Guards the independent series detail page: it must rely on real IPC APIs (no fixtures),
// consume the Modern Cinema design system and style itself with --mc-* tokens only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const postcss = require('postcss');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'src/components/SeriesDetail.jsx'), 'utf8');
const model = fs.readFileSync(path.join(root, 'src/components/seriesDetailModel.mjs'), 'utf8');
const css = postcss.parse(fs.readFileSync(path.join(root, 'src/components/SeriesDetail.css'), 'utf8'));

for (const api of ['getSeriesEpisodes', 'getPublicDetails', 'searchResolve', 'playSeries']) {
  assert.ok(source.includes(`api.${api}`), `detail page calls real API: ${api}`);
}
assert.ok(source.includes("from '../ui/index.js'"), 'detail page composes shared src/ui components');
assert.match(source, /role="status"/, 'loading state is announced');
assert.match(source, /role="alert"/, 'errors are announced');
assert.match(source, /await api\.getSeriesEpisodes\(id\)/, 'episodes come from the local/registry IPC');
assert.ok(!/fixture|mock|示例剧集|假数据|占位数据/i.test(source + model), 'detail page contains no mock fixtures');

const cssText = css.toString();
assert.equal(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i.test(cssText), false, 'SeriesDetail.css uses tokens, not raw colours');
assert.ok(cssText.includes('@media (prefers-reduced-motion: reduce)'), 'reduced motion is honoured');
css.walkDecls(declaration => {
  for (const reference of declaration.value.matchAll(/var\((--[\w-]+)\)/g)) {
    assert.ok(reference[1].startsWith('--mc-') || reference[1] === '--content-wide', `SeriesDetail.css consumes design tokens, got ${reference[1]}`);
  }
});

// Pure model test coverage lives in src/components/__tests__/series-detail-model.test.mjs (picked up by npm test).
console.log('PASS series detail: real IPC calls, shared UI components, token-only styles');
