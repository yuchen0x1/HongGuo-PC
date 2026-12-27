import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { transformSync } from 'esbuild';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const uiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cache = new Map();

function load(name) {
  const file = path.join(uiDir, name);
  if (cache.has(file)) return cache.get(file).exports;
  const source = fs.readFileSync(file, 'utf8');
  const code = transformSync(source, { loader: file.endsWith('.jsx') ? 'jsx' : 'js', format: 'cjs', jsx: 'transform', target: 'node20' }).code;
  const module = { exports: {} };
  cache.set(file, module);
  const localRequire = (spec) => {
    if (spec === 'react') return React;
    if (spec.endsWith('.css')) return {};
    if (spec.startsWith('.')) {
      const base = path.resolve(path.dirname(file), spec);
      const hit = [base, `${base}.jsx`, `${base}.js`, `${base}.mjs`].find(candidate => fs.existsSync(candidate));
      return load(path.relative(uiDir, hit));
    }
    return require(spec);
  };
  new Function('require', 'module', 'exports', code)(localRequire, module, module.exports);
  return module.exports;
}

const render = (name, props = {}, children) => renderToStaticMarkup(React.createElement(load(name).default, props, children));

test('Button exposes variant, size, busy and disabled semantics', () => {
  const html = render('Button.jsx', { variant: 'primary', size: 'sm', block: true }, '开始下载');
  assert.match(html, /class="mc-btn mc-btn--primary mc-btn--sm mc-btn--block"/);
  assert.match(html, /<span class="mc-btn__label">开始下载<\/span>/);
  assert.doesNotMatch(html, /disabled/);
  const loading = render('Button.jsx', { loading: true }, '保存');
  assert.match(loading, /disabled=""/);
  assert.match(loading, /aria-busy="true"/);
  assert.match(loading, /mc-btn__spinner/);
  assert.doesNotThrow(() => render('Button.jsx', { variant: 'unknown-variant' }, 'x'), 'unknown variant falls back to class without throwing');
});

test('IconButton requires an accessible label and renders it as aria-label and title', () => {
  assert.throws(() => render('IconButton.jsx', { icon: '×' }), /aria-label/);
  const html = render('IconButton.jsx', { label: '关闭', icon: '×' });
  assert.match(html, /aria-label="关闭"/);
  assert.match(html, /title="关闭"/);
  assert.match(html, /mc-icon-btn--ghost/);
});

test('Chip is a pressable button only when interactive, otherwise a static span', () => {
  const staticChip = render('Chip.jsx', { selected: true }, '悬疑');
  assert.match(staticChip, /^<span class="mc-chip is-selected">悬疑<\/span>$/);
  const button = render('Chip.jsx', { selected: false, onClick() {} }, '悬疑');
  assert.match(button, /aria-pressed="false"/);
  assert.match(button, /<button/);
  const pressed = render('Chip.jsx', { selected: true, onClick() {} }, '悬疑');
  assert.match(pressed, /aria-pressed="true"/);
});

test('SegmentedControl exposes tablist, roving tabIndex and selected state', () => {
  const html = render('SegmentedControl.jsx', {
    label: '搜索方式',
    value: 'download',
    options: [{ id: 'search', label: '搜索' }, { id: 'download', label: '下载' }],
  });
  assert.match(html, /role="tablist" aria-label="搜索方式"/);
  assert.equal((html.match(/role="tab"/g) || []).length, 2);
  assert.equal((html.match(/aria-selected="true"/g) || []).length, 1);
  assert.match(html, /aria-selected="true"[^>]*tabindex="0"/);
  assert.match(html, /aria-selected="false"[^>]*tabindex="-1"/);
  assert.throws(() => render('SegmentedControl.jsx', { options: [] }), /aria-label/);
});

test('nextEnabledIndex implements wrap-around arrow keys, Home and End', () => {
  const { nextEnabledIndex } = load('a11y.js');
  assert.equal(nextEnabledIndex(0, 'ArrowRight', 3), 1);
  assert.equal(nextEnabledIndex(2, 'ArrowRight', 3), 0);
  assert.equal(nextEnabledIndex(0, 'ArrowLeft', 3), 2);
  assert.equal(nextEnabledIndex(1, 'Home', 3), 0);
  assert.equal(nextEnabledIndex(0, 'End', 3), 2);
  assert.equal(nextEnabledIndex(1, 'Enter', 3), 1);
  assert.equal(nextEnabledIndex(0, 'ArrowRight', 0), -1);
});

test('SearchField links label to input and only shows clear while a value exists', () => {
  const empty = render('SearchField.jsx', { label: '搜索短剧', placeholder: '输入剧名', value: '' });
  assert.match(empty, /<label[^>]+for="[^"]+-search"[^>]*>搜索短剧<\/label>/);
  assert.match(empty, /<input[^>]+id="[^"]+-search"/);
  assert.match(empty, /type="search"/);
  assert.doesNotMatch(empty, /mc-search__clear/);
  const filled = render('SearchField.jsx', { label: '搜索短剧', value: '归路' });
  assert.match(filled, /aria-label="清空搜索"/);
  assert.throws(() => render('SearchField.jsx', { value: '' }), /label/);
});

test('PageHeader renders a single h1, description and actions', () => {
  const html = render('PageHeader.jsx', { title: '我的剧库', description: '收藏、追剧与观看记录' });
  assert.equal((html.match(/<h1/g) || []).length, 1);
  assert.match(html, /<h1 class="mc-page-header__title">我的剧库<\/h1>/);
  assert.match(html, /收藏、追剧与观看记录/);
  assert.doesNotMatch(html, /mc-page-header__actions/);
});

test('SectionHeader renders an h2 with optional count and action', () => {
  const html = render('SectionHeader.jsx', { title: '继续观看', count: 3 });
  assert.match(html, /<h2 class="mc-section-header__title">继续观看<\/h2>/);
  assert.match(html, /mc-section-header__count">3</);
});

test('PosterCard keeps 3:4 artwork, real cover and accessible activation', () => {
  const staticCard = render('PosterCard.jsx', { title: '归路', meta: '全 40 集' });
  assert.match(staticCard, /^<div class="mc-poster-card">/);
  assert.match(staticCard, /mc-poster-card__placeholder">暂无封面</);
  assert.doesNotMatch(staticCard, /<img/);
  const cover = render('PosterCard.jsx', { title: '归路', cover: 'https://example.invalid/a.jpg', meta: '全 40 集', onClick() {} });
  assert.match(cover, /^<button type="button" class="mc-poster-card"/);
  assert.match(cover, /aria-label="归路，全 40 集"/);
  assert.match(cover, /<img class="mc-poster-card__img" src="https:\/\/example\.invalid\/a\.jpg" alt="" loading="lazy"/);
  assert.throws(() => render('PosterCard.jsx', {}), /title/);
});

test('Badge falls back to neutral for unknown tones', () => {
  assert.match(render('Badge.jsx', { tone: 'danger' }, '失败'), /mc-badge mc-badge--danger/);
  assert.match(render('Badge.jsx', { tone: 'invented' }, '文本'), /mc-badge mc-badge--neutral/);
});

test('ProgressBar clamps values and exposes bounded ARIA progress values', () => {
  const over = render('ProgressBar.jsx', { value: 140, label: '下载进度' });
  assert.match(over, /role="progressbar"/);
  assert.match(over, /aria-valuemin="0"/);
  assert.match(over, /aria-valuemax="100"/);
  assert.match(over, /aria-valuenow="100"/);
  assert.match(over, /aria-valuetext="100%"/);
  assert.match(over, /style="width:100%"/);
  const under = render('ProgressBar.jsx', { value: -3, label: '下载进度' });
  assert.match(under, /aria-valuenow="0"/);
  const invalid = render('ProgressBar.jsx', { value: Number.NaN, label: '下载进度' });
  assert.match(invalid, /aria-valuenow="0"/);
  assert.throws(() => render('ProgressBar.jsx', { value: 1 }), /label/);
});

test('EmptyState is a status region and Skeleton is hidden from assistive tech', () => {
  const empty = render('EmptyState.jsx', { title: '还没有收藏', description: '在剧集详情页点收藏' });
  assert.match(empty, /role="status"/);
  assert.match(empty, /还没有收藏/);
  const skeleton = render('Skeleton.jsx', { variant: 'poster' });
  assert.match(skeleton, /aria-hidden="true"/);
  assert.match(skeleton, /mc-skeleton mc-skeleton--poster/);
  assert.match(render('Skeleton.jsx', { variant: 'poster', width: 120 }), /style="width:120px"/);
});

test('index.js exports every base component exactly once', () => {
  const exportsList = load('index.js');
  for (const name of ['Button', 'IconButton', 'Chip', 'SegmentedControl', 'SearchField', 'PageHeader', 'SectionHeader', 'PosterCard', 'Badge', 'ProgressBar', 'EmptyState', 'Skeleton']) {
    assert.equal(typeof exportsList[name], 'function', `${name} is exported`);
  }
  const files = fs.readdirSync(uiDir).filter(file => file.endsWith('.jsx'));
  assert.equal(files.length, 12, 'base component count stays at the documented first batch of 12');
});
