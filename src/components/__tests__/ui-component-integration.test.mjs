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
const uiDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../ui');

function loadComponent(name, react = React) {
  const filename = path.join(uiDirectory, `${name}.jsx`);
  const source = fs.readFileSync(filename, 'utf8');
  const code = transformSync(source, { loader: 'jsx', format: 'cjs', jsx: 'transform', target: 'node20' }).code;
  const module = { exports: {} };
  const localRequire = specifier => {
    if (specifier === 'react') return react;
    if (specifier.endsWith('.css')) return {};
    return require(specifier);
  };
  new Function('require', 'module', 'exports', code)(localRequire, module, module.exports);
  return module.exports.default;
}

function renderMarkup(name, props) {
  return renderToStaticMarkup(React.createElement(loadComponent(name), props));
}

function mountComponent(name) {
  const states = [];
  const dependencies = [];
  let cursor = 0;
  let effects = [];
  const react = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
    useState(initial) {
      const stateIndex = cursor++;
      if (!(stateIndex in states)) states[stateIndex] = typeof initial === 'function' ? initial() : initial;
      return [states[stateIndex], value => { states[stateIndex] = typeof value === 'function' ? value(states[stateIndex]) : value; }];
    },
    useEffect(effect, nextDependencies) {
      const effectIndex = cursor++;
      if (!dependencies[effectIndex] || nextDependencies.some((value, index) => !Object.is(value, dependencies[effectIndex][index]))) {
        dependencies[effectIndex] = nextDependencies;
        effects.push(effect);
      }
    },
    useId: () => 'integration-search',
  };
  const Component = loadComponent(name, react);
  return {
    render(props) {
      cursor = 0;
      effects = [];
      const tree = Component(props);
      effects.forEach(effect => effect());
      return tree;
    },
  };
}

function findNode(tree, predicate) {
  if (!tree || typeof tree !== 'object') return undefined;
  if (predicate(tree)) return tree;
  for (const child of tree.children || []) {
    const found = findNode(child, predicate);
    if (found) return found;
  }
  return undefined;
}

test('page and section headings retain accessible target IDs and optional descriptions', () => {
  const page = renderMarkup('PageHeader', { title: '真实剧集标题', titleId: 'home-title', description: '继续观看', actions: '返回' });
  assert.ok(page.includes('<h1 id="home-title" class="mc-page-header__title">真实剧集标题</h1>'));
  assert.match(page, /mc-page-header__actions/);
  const section = renderMarkup('SectionHeader', { title: '继续观看', titleId: 'continue-title', description: '从上次停下的位置接着看。', count: 3 });
  assert.ok(section.includes('<h2 id="continue-title" class="mc-section-header__title">继续观看</h2>'));
  assert.match(section, /mc-section-header__desc">从上次停下的位置接着看。/);
  assert.match(section, /mc-section-header__count">3</);
  assert.equal((section.match(/<h2/g) || []).length, 1);
});

test('poster errors show an accessible placeholder and a different cover can load again', () => {
  const renderer = mountComponent('PosterCard');
  const firstCover = { title: '真实剧集标题', cover: 'https://example.invalid/first.jpg' };
  const secondCover = { ...firstCover, cover: 'https://example.invalid/second.jpg' };
  const first = renderer.render(firstCover);
  findNode(first, node => node.type === 'img').props.onError();
  const failed = renderer.render(firstCover);
  assert.equal(findNode(failed, node => node.type === 'img'), undefined);
  assert.ok(findNode(failed, node => node.props.className === 'mc-poster-card__placeholder'));
  const replacement = renderer.render(secondCover);
  assert.equal(findNode(replacement, node => node.type === 'img').props.src, secondCover.cover);
  findNode(replacement, node => node.type === 'img').props.onError();
  const replacementFailure = renderer.render(secondCover);
  assert.equal(findNode(replacementFailure, node => node.type === 'img'), undefined);
  const retried = renderer.render(firstCover);
  assert.equal(findNode(retried, node => node.type === 'img').props.src, firstCover.cover);
});

test('interactive posters forward DOM attributes and disable activation while opening', () => {
  const props = { title: '真实剧集标题', onClick() {}, 'data-series-id': 'real-series', 'aria-label': '打开真实剧集' };
  const ready = renderMarkup('PosterCard', props);
  assert.match(ready, /^<button/);
  assert.match(ready, /data-series-id="real-series"/);
  assert.match(ready, /aria-label="打开真实剧集"/);
  assert.doesNotMatch(ready, /disabled/);
  const disabled = renderMarkup('PosterCard', { ...props, disabled: true });
  assert.match(disabled, /disabled=""/);
  const opening = renderMarkup('PosterCard', { ...props, loading: true });
  assert.match(opening, /disabled=""/);
  assert.match(opening, /aria-busy="true"/);
  assert.match(opening, /mc-poster-card__loading/);
  const staticPoster = renderMarkup('PosterCard', { title: '真实剧集标题', disabled: true, 'data-series-id': 'real-series' });
  assert.match(staticPoster, /^<div/);
  assert.doesNotMatch(staticPoster, /<button/);
  assert.match(staticPoster, /data-series-id="real-series"/);
});

test('posters only render valid credential-free HTTP image addresses and keep labels escaped', () => {
  for (const cover of ['javascript:invalid', 'data:text/plain,invalid', 'file:///local/image.png', '//example.invalid/a.jpg', 'https://user:pass@example.invalid/a.jpg', 'https://example.invalid/<image>.jpg', 'https://example.invalid/quoted"image.jpg', 'https://example.invalid/line\nbreak.jpg', {}, null]) {
    const markup = renderMarkup('PosterCard', { title: '<title>', meta: '<metadata>', cover });
    assert.doesNotMatch(markup, /<img/);
    assert.match(markup, /mc-poster-card__placeholder/);
    assert.match(markup, /&lt;title&gt;/);
    assert.match(markup, /&lt;metadata&gt;/);
  }
  const markup = renderMarkup('PosterCard', { title: '真实封面', cover: 'https://example.invalid/image%20name.jpg?width=640&height=0' });
  assert.match(markup, /src="https:\/\/example\.invalid\/image%20name\.jpg\?width=640&amp;height=0"/);
});

test('search fields forward native input behavior while keeping string change callbacks', () => {
  const renderer = mountComponent('SearchField');
  const values = [];
  let submitted = false;
  const keyHandler = event => { submitted = event.key === 'Enter'; };
  const tree = renderer.render({ label: '搜索短剧', value: '剧名', onChange: value => values.push(value), onKeyDown: keyHandler, name: 'query', maxLength: 80, autoComplete: 'off', 'aria-describedby': 'search-help', inputClassName: 'legacy-search' });
  const input = findNode(tree, node => node.type === 'input');
  assert.equal(input.props.name, 'query');
  assert.equal(input.props.maxLength, 80);
  assert.equal(input.props.autoComplete, 'off');
  assert.equal(input.props['aria-describedby'], 'search-help');
  assert.equal(input.props.className, 'mc-search__input legacy-search');
  input.props.onChange({ target: { value: '新的剧名' } });
  assert.deepEqual(values, ['新的剧名']);
  input.props.onKeyDown({ key: 'Enter' });
  assert.equal(submitted, true);
  findNode(tree, node => node.type === 'button').props.onClick();
  assert.deepEqual(values, ['新的剧名', '']);
});

test('disabled and read-only search fields keep their input and clear action locked', () => {
  for (const mode of ['disabled', 'readOnly']) {
    const renderer = mountComponent('SearchField');
    let changes = 0;
    const props = { label: '搜索短剧', value: '保留查询', [mode]: true, onClear: () => { changes++; } };
    const tree = renderer.render(props);
    assert.equal(findNode(tree, node => node.type === 'input').props[mode], true);
    const clear = findNode(tree, node => node.type === 'button');
    assert.equal(clear.props.disabled, true);
    clear.props.onClick();
    assert.equal(changes, 0);
  }
});
