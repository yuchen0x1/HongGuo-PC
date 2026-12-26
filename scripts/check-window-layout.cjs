const assert = require('node:assert/strict');
const { fitWindowBounds, getWindowScale, saveWindowZoom } = require('../src/native/window-layout');
const screen = { x: 0, y: 25, width: 1440, height: 850 };
const current = { x: 100, y: 100, width: 1100, height: 750 };
const portrait = fitWindowBounds('portrait', current, screen);
assert(portrait.height > portrait.width);
assert.equal(portrait.width, 620);
assert(portrait.y >= screen.y && portrait.y + portrait.height <= 875);
assert.deepEqual(fitWindowBounds('landscape', current, screen, current), current);
const secondary = { x: -1024, y: 0, width: 1024, height: 700 };
const moved = fitWindowBounds('landscape', portrait, secondary, current);
assert(moved.x >= -1024 && moved.x + moved.width <= 0);
assert(moved.height <= 700);
const small = fitWindowBounds('portrait', current, { x: 0, y: 0, width: 800, height: 600 });
assert(small.width < small.height && small.height <= 600);
assert.throws(() => fitWindowBounds('invalid', current, screen), /Invalid/);
assert.equal(getWindowScale(), 1, 'default font size is independent of window width');
assert.equal(getWindowScale(0.8), 0.8, 'only the user preference controls zoom');
for (const invalid of [undefined, null, '0.8', NaN, Infinity]) assert.equal(getWindowScale(invalid), 1);
assert.equal(getWindowScale(0.1), 0.5);
assert.equal(getWindowScale(10), 2);
let saved = { download_quality: '720p', custom_sources: [{ id: 'kept' }] };
const store = { getSettings: () => saved, saveSettings: value => { saved = value; } };
saveWindowZoom(store, 'out');
assert.equal(saved.ui_zoom, 0.9);
assert.equal(saved.download_quality, '720p');
assert.deepEqual(saved.custom_sources, [{ id: 'kept' }]);
assert.equal(getWindowScale(store.getSettings().ui_zoom), 0.9, 'new window restores the saved preference');
saved = { ...saved, max_concurrent: 4 };
saveWindowZoom(store, 'in');
assert.equal(saved.ui_zoom, 1);
assert.equal(saved.max_concurrent, 4, 'zoom merges the latest options');
saveWindowZoom(store, 'out');
saveWindowZoom(store, 'reset');
assert.equal(saved.ui_zoom, 1);
const beforeFailure = saved;
assert.throws(() => saveWindowZoom({ ...store, saveSettings() { throw Error('disk full'); } }, 'out'), /disk full/);
assert.equal(saved, beforeFailure, 'failed zoom save does not mutate existing settings');
assert.throws(() => saveWindowZoom(store, 'invalid'), /Invalid/);
console.log('PASS window layout: portrait, round trip, moved display, small display, invalid mode');
console.log('PASS font size uses only the saved user zoom preference');
console.log('PASS user zoom: activation, resize/fullscreen, layout, reload, latest-setting merge, bounds, reset and save failure');

const fs = require('node:fs');
const path = require('node:path');
const postcss = require('postcss');
const sourceRoot = path.join(__dirname, '../src');
for (const file of fs.readdirSync(sourceRoot, { recursive: true }).filter(file => file.endsWith('.css'))) {
  const css = postcss.parse(fs.readFileSync(path.join(sourceRoot, file), 'utf8'));
  const declarations = [];
  css.walkDecls(/^(font|font-size)$/, declaration => declarations.push(declaration));
  declarations.forEach(declaration => {
    assert(!/\b[\d.]+(?:[sld]?v[whib]|[sld]?vmin|[sld]?vmax|cq[whib]|cqmin|cqmax)\b/.test(declaration.value), `${file}: font size must not follow viewport dimensions`);
    for (let parent = declaration.parent; parent; parent = parent.parent) {
      assert(!(parent.type === 'atrule' && parent.name === 'media' && /(?:width|height|orientation)/.test(parent.params)), `${file}: responsive layout must preserve font size`);
    }
  });
}
console.log('PASS responsive CSS preserves font sizes across window dimensions');

const playerSource = fs.readFileSync(path.join(sourceRoot, 'components/Player.jsx'), 'utf8');
const playerCss = fs.readFileSync(path.join(sourceRoot, 'components/Player.css'), 'utf8');
assert.match(playerSource, /role="separator"[\s\S]*?aria-label="调整视频与选集宽度"/, 'player exposes a draggable video/episode divider');
assert.match(playerSource, /hongguo:player-episode-width/, 'player remembers the chosen episode panel width');
assert.match(playerSource, /PLAYER_VIDEO_MIN_WIDTH/, 'dragging keeps a minimum video width');
assert.match(playerCss, /--player-episode-width/, 'player grid uses the resizable episode column width');
assert.match(playerCss, /body\.player-resizing/, 'dragging locks the resize cursor');
assert.match(playerSource, /onLostPointerCapture=\{endEpisodeResize\}/, 'losing pointer capture ends divider drag');
assert.match(playerSource, /window\.addEventListener\('blur', stopOnWindowBlur\)/, 'window blur ends divider drag');
assert.match(playerSource, /window\.removeEventListener\('blur', stopOnWindowBlur\)/, 'blur listener is cleaned up after divider drag');
console.log('PASS player divider resizes the video area, remembers the width and keeps the video minimum');

// Appearance preferences use the same local profile as the existing theme.
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const memory = new Map();
let failStorage = false;
const dataset = {};
const appearance = { module: { exports: {} }, window: { localStorage: {
  getItem: key => memory.get(key) ?? null,
  setItem(key, value) { if (failStorage) throw Error('disk full'); memory.set(key, value); },
} }, document: { documentElement: { dataset } } };
vm.runInNewContext(transformSync(fs.readFileSync(path.join(sourceRoot, 'theme.js'), 'utf8'), { format: 'cjs' }).code, appearance);
const { getPosterSize, setPosterSize, initializePosterSize } = appearance.module.exports;
assert.equal(typeof getPosterSize, 'function', 'poster size preference is available');
assert.equal(getPosterSize(), 'standard');
initializePosterSize();
assert.equal(dataset.posterSize, 'standard');
for (const size of ['small', 'standard', 'large', 'extra-large']) {
  setPosterSize(size);
  assert.equal(getPosterSize(), size);
  assert.equal(dataset.posterSize, size);
}
assert.throws(() => setPosterSize('invalid'));
assert.equal(getPosterSize(), 'extra-large');
failStorage = true;
assert.throws(() => setPosterSize('small'), /disk full/);
assert.equal(dataset.posterSize, 'extra-large', 'failed persistence preserves visible size');
failStorage = false;
memory.set('hongguo-experience-preview:poster-size', 'invalid');
initializePosterSize();
assert.equal(dataset.posterSize, 'standard', 'invalid stored values fall back safely');
console.log('PASS poster size: presets, startup restore, invalid values and failed saves');

const themeCss = postcss.parse(fs.readFileSync(path.join(sourceRoot, 'index.css'), 'utf8'));
const darkInputSelectors = [];
const darkFocusSelectors = [];
themeCss.walkRules(rule => {
  if (rule.selector === ':root[data-theme="dark"] .input-field') darkInputSelectors.push(rule);
  if (rule.selector === ':root[data-theme="dark"] .input-field:focus') darkFocusSelectors.push(rule);
  const isInputRule = rule.selector.split(',').some(selector => selector.trim().endsWith('.input-field') || selector.trim().includes('.input-field:'));
  if (!isInputRule) return;
  const isDarkInputRule = rule.selector.split(',').every(selector => selector.trim().startsWith(':root[data-theme="dark"]'));
  rule.walkDecls(declaration => {
    if (declaration.value.includes('rgba(13, 17, 25') || declaration.value.includes('rgba(16, 21, 32') || declaration.value.includes('rgba(255, 255, 255, .12)')) {
      assert(isDarkInputRule, `dark-only input styling must be scoped to the dark theme: ${rule.selector}`);
    }
  });
});
assert.equal(darkInputSelectors.length, 1, 'Cyber input surface is scoped to dark theme');
assert.equal(darkFocusSelectors.length, 1, 'Cyber input focus styling is scoped to dark theme');
const themedInputSelectors = [':root[data-theme="dark"] .input-field', ':root[data-theme="dark"] .input-field:focus', ':root:not([data-theme="dark"]) .input-field', ':root:not([data-theme="dark"]) .input-field:focus'];
for (const selector of themedInputSelectors) {
  const rule = themeCss.nodes.find(node => node.type === 'rule' && node.selector === selector);
  assert(rule, `theme input rule is present: ${selector}`);
  const declarationsByProperty = new Map();
  rule.walkDecls(declaration => declarationsByProperty.set(declaration.prop, declaration.value));
  assert(!declarationsByProperty.has('background'), `${selector}: use background-color so the select arrow background is preserved`);
}
const selectRule = themeCss.nodes.find(node => node.type === 'rule' && node.selector.includes('select.input-field'));
assert(selectRule, 'custom select arrow rule is present');
const selectDeclarations = new Map();
selectRule.walkDecls(declaration => selectDeclarations.set(declaration.prop, declaration.value));
assert.equal(selectDeclarations.get('background-repeat'), 'no-repeat', 'custom select arrow must not tile');
assert.equal(selectDeclarations.get('background-size'), '12px 12px', 'custom select arrow size is explicit');
// 6.45：任何 `.input-field` 规则都不能写 background 简写。带 var() 的简写在计算期展开时
// 会把没写出来的 background-repeat/position/size 重置为初始值，聚焦时让 select 的箭头
// 从「右侧单个 12px」变成平铺整格。基础规则和 :focus 规则同样受此约束。
themeCss.walkRules(rule => {
  const targetsInputField = rule.selector.split(',').some(part => {
    const selector = part.trim();
    return selector === '.input-field' || selector.endsWith(' .input-field') || selector.includes('.input-field:');
  });
  if (!targetsInputField) return;
  rule.walkDecls(declaration => {
    assert.notEqual(declaration.prop, 'background', `${rule.selector}: use background-color so the select arrow background is preserved`);
  });
});
// 聚焦时只保留一层圈：.input-field 已有边框变色 + 3px 光晕，全局 3px outline 会形成「框套框」。
const focusVisibleRule = themeCss.nodes.find(node => node.type === 'rule' && node.selector === '.input-field:focus-visible');
assert(focusVisibleRule, '.input-field:focus-visible is declared explicitly');
const focusVisibleDeclarations = new Map();
focusVisibleRule.walkDecls(declaration => focusVisibleDeclarations.set(declaration.prop, declaration.value));
assert.equal(focusVisibleDeclarations.get('outline'), 'none', 'focused input keeps a single focus ring');
console.log('PASS theme CSS: Cyber input surfaces and focus styles are dark-theme only');
console.log('PASS select CSS: theme background rules preserve one non-repeating arrow');
console.log('PASS input CSS: no background shorthand and a single focus ring');
