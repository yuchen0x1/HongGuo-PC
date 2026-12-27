import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { transformSync } from 'esbuild';
import { buildSeriesView, buildResumeInfo, normalizeEpisodes, episodeStatusLabel } from '../seriesDetailModel.mjs';
import { waitForRequest } from '../randomDramaModel.mjs';

const source = fs.readFileSync(new URL('../SeriesDetail.jsx', import.meta.url), 'utf8');
const code = transformSync(source, { loader: 'jsx', format: 'cjs' }).code;
const components = Object.fromEntries(['PageHeader', 'SectionHeader', 'PosterCard', 'Badge', 'Button', 'EmptyState', 'Skeleton'].map(name => [name, name]));

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function data(seriesId, title = seriesId) {
  return { success: true, data: { series_id: seriesId, series_title: title, total: 2, episodes: [
    { vid: `${seriesId}-1`, vid_index: 1, title: '', status: 'missing' },
    { vid: `${seriesId}-2`, vid_index: 2, title: '', status: 'missing' },
  ] } };
}

function mount(api, initialProps = {}) {
  const slots = [];
  const navigations = [];
  let props = { seriesId: '7000001', active: true, onNavigate: page => navigations.push(page), ...initialProps };
  let cursor = 0;
  let dirty = false;
  let tree;
  let pendingEffects = [];
  const equalDeps = (before, after) => before && after && before.length === after.length && after.every((value, index) => Object.is(value, before[index]));
  const react = {
    createElement(type, attributes, ...children) { return { type, props: { ...attributes, children } }; },
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], value => {
        const next = typeof value === 'function' ? value(slots[index]) : value;
        if (!Object.is(slots[index], next)) { slots[index] = next; dirty = true; }
      }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ||= { current: initial }; },
    useCallback(callback, deps) {
      const index = cursor++;
      if (!slots[index] || !equalDeps(slots[index].deps, deps)) slots[index] = { callback, deps };
      return slots[index].callback;
    },
    useEffect(effect, deps) {
      const index = cursor++;
      if (!slots[index] || !equalDeps(slots[index].deps, deps)) {
        const previous = slots[index];
        slots[index] = { deps };
        pendingEffects.push(() => { previous?.cleanup?.(); slots[index].cleanup = effect(); });
      }
    },
  };
  const module = { exports: {} };
  const localRequire = spec => {
    if (spec === 'react') return react;
    if (spec === '../ui/index.js') return components;
    if (spec === './seriesDetailModel.mjs') return { buildSeriesView, buildResumeInfo };
    if (spec === './randomDramaModel.mjs') return { waitForRequest };
    if (spec.endsWith('.css')) return {};
    throw new Error(`Unexpected import: ${spec}`);
  };
  new Function('require', 'module', 'exports', 'window', code)(localRequire, module, module.exports, { electronAPI: api });
  function render() {
    cursor = 0;
    dirty = false;
    tree = module.exports.default(props);
    const effects = pendingEffects;
    pendingEffects = [];
    effects.forEach(effect => effect());
    return tree;
  }
  function nodes(value) {
    if (Array.isArray(value)) return value.flatMap(nodes);
    if (!value || typeof value !== 'object') return [];
    return [value, ...nodes(value.props?.children), ...nodes(value.props?.actions), ...nodes(value.props?.action)];
  }
  function text(value) {
    if (Array.isArray(value)) return value.map(text).join('');
    if (typeof value === 'string' || typeof value === 'number') return String(value);
    if (!value || typeof value !== 'object') return '';
    return [value.props?.title, value.props?.description, text(value.props?.children), text(value.props?.actions), text(value.props?.action)].filter(Boolean).join(' ');
  }
  render();
  return {
    navigations,
    nodes: () => nodes(tree),
    text: () => text(tree),
    async flush() {
      for (let turn = 0; turn < 30; turn++) { await Promise.resolve(); if (dirty) render(); }
    },
    update(patch) { props = { ...props, ...patch }; render(); },
    button(label) { return nodes(tree).find(node => node.type === 'Button' && text(node).includes(label)); },
    unmount() { slots.forEach(slot => slot?.cleanup?.()); },
  };
}

test('detail loading, loaded and failed views all provide return navigation and absent metadata stops loading', async () => {
  const episodes = deferred();
  const ui = mount({ getSeriesEpisodes: () => episodes.promise });
  try {
    assert.ok(ui.button('返回发现'));
    episodes.resolve(data('7000001', '第一部'));
    await ui.flush();
    assert.match(ui.text(), /第一部/);
    assert.match(ui.text(), /暂未提供简介/);
    assert.doesNotMatch(ui.text(), /正在读取简介/);
    ui.button('返回发现').props.onClick();
    assert.deepEqual(ui.navigations, ['browse']);
  } finally { ui.unmount(); }
  const failed = mount({ getSeriesEpisodes: async () => ({ success: false, error: '读取失败' }) });
  try {
    await failed.flush();
    assert.ok(failed.button('返回发现'));
    assert.match(failed.text(), /读取失败/);
  } finally { failed.unmount(); }
});

test('switching series immediately removes the old title and only new episode indices can be played', async () => {
  const pending = deferred();
  const calls = [];
  const ui = mount({
    getSeriesEpisodes: async seriesId => seriesId === '7000001' ? data(seriesId, '旧剧') : pending.promise,
    playSeries: async payload => { calls.push(payload); return { success: true }; },
  });
  try {
    await ui.flush();
    assert.match(ui.text(), /旧剧/);
    ui.update({ seriesId: '7000002' });
    assert.doesNotMatch(ui.text(), /旧剧/);
    assert.equal(ui.button('开始播放'), undefined);
    pending.resolve(data('7000002', '新剧'));
    await ui.flush();
    assert.match(ui.text(), /新剧/);
    const episode = ui.nodes().find(node => node.type === 'button' && node.props.className?.startsWith('detail-episode'));
    await episode.props.onClick();
    assert.equal(calls[0].seriesId, '7000002');
    assert.equal(calls[0].vidIndex, 1);
  } finally { ui.unmount(); }
});

test('late metadata responses from a previous series never replace the current series', async () => {
  const oldInfo = deferred();
  const ui = mount({
    getSeriesEpisodes: async seriesId => data(seriesId),
    getPublicDetails: seriesId => seriesId === '7000001' ? oldInfo.promise : Promise.resolve({ description: '新简介' }),
  });
  try {
    await ui.flush();
    ui.update({ seriesId: '7000002' });
    await ui.flush();
    oldInfo.resolve({ description: '旧简介' });
    await ui.flush();
    assert.match(ui.text(), /新简介/);
    assert.doesNotMatch(ui.text(), /旧简介/);
  } finally { ui.unmount(); }
});

test('leaving during a missing-registry resolve stops retrying playback and stale local navigation', async () => {
  const resolved = deferred();
  let calls = 0;
  const ui = mount({
    getSeriesEpisodes: async seriesId => data(seriesId),
    playSeries: async () => { calls++; return { success: false, code: 'SERIES_NOT_FOUND' }; },
    searchResolve: () => resolved.promise,
  });
  try {
    await ui.flush();
    const play = ui.button('开始播放').props.onClick();
    await ui.flush();
    ui.update({ active: false });
    resolved.resolve({ success: true });
    await play;
    await ui.flush();
    assert.equal(calls, 1);
    assert.deepEqual(ui.navigations, []);
  } finally { ui.unmount(); }
});

test('duplicate immediate clicks issue one play request and a completed request cannot navigate after leaving', async () => {
  const response = deferred();
  let calls = 0;
  const ui = mount({
    getSeriesEpisodes: async seriesId => data(seriesId),
    playSeries: () => { calls++; return response.promise; },
  });
  try {
    await ui.flush();
    const click = ui.button('开始播放').props.onClick;
    const first = click();
    const second = click();
    assert.equal(calls, 1);
    ui.update({ active: false });
    response.resolve({ success: true });
    await Promise.all([first, second]);
    assert.deepEqual(ui.navigations, []);
  } finally { ui.unmount(); }
});

test('resume labels use watch history without consuming the player position API', async () => {
  let positionReads = 0;
  const ui = mount({
    getSeriesEpisodes: async seriesId => data(seriesId),
    getWatchHistory: async () => ({ success: true, results: [{ series_id: '7000001', vid_index: 2, currentTime: 35 }] }),
    getPlaybackPosition: () => { positionReads++; },
  });
  try {
    await ui.flush();
    assert.ok(ui.button('继续观看 · 第 2 集'));
    assert.equal(positionReads, 0);
  } finally { ui.unmount(); }
});

test('resume information rejects mismatched, finished, invalid and unavailable saved episodes', () => {
  const detail = data('7000001').data;
  const record = { series_id: '7000001', vid_index: 2, currentTime: 35 };
  assert.deepEqual(buildResumeInfo(detail, record), { index: 2, currentTime: 35 });
  assert.equal(buildResumeInfo(detail, { ...record, series_id: '7000002' }), null);
  assert.equal(buildResumeInfo(detail, { ...record, completed: true }), null);
  assert.equal(buildResumeInfo(detail, { ...record, vid_index: 999 }), null);
  assert.equal(buildResumeInfo(detail, { ...record, currentTime: -1 }), null);
  assert.equal(buildResumeInfo(detail, null), null);
});

test('the primary action starts at the first episode without history and preserves a real resume request', async () => {
  for (const watched of [false, true]) {
    const calls = [];
    const ui = mount({
      getSeriesEpisodes: async seriesId => data(seriesId),
      getWatchHistory: async () => ({ success: true, results: watched ? [{ series_id: '7000001', vid_index: 2, currentTime: 35 }] : [] }),
      playSeries: async payload => { calls.push(payload); return { success: true }; },
    });
    try {
      await ui.flush();
      await ui.button(watched ? '继续观看' : '开始播放').props.onClick();
      assert.deepEqual(calls, watched
        ? [{ seriesId: '7000001', resume: true }]
        : [{ seriesId: '7000001', vidIndex: 1 }]);
    } finally { ui.unmount(); }
  }
});

test('a provided return action preserves the caller navigation context', () => {
  let returns = 0;
  const ui = mount({}, { onBack: () => { returns++; }, backLabel: '返回首页' });
  try {
    ui.button('返回首页').props.onClick();
    assert.equal(returns, 1);
    assert.deepEqual(ui.navigations, []);
  } finally { ui.unmount(); }
});

test('locked episode access is preserved in the detail model and takes precedence over download status', () => {
  const detail = data('7000001').data;
  detail.episodes[0].locked = true;
  detail.episodes[0].status = 'completed';
  const episodes = normalizeEpisodes(detail);
  assert.equal(episodes[0].locked, true);
  assert.equal(episodes[1].locked, false);
  assert.equal(episodes[0].statusLabel, '需在来源平台解锁');
  assert.equal(episodeStatusLabel(detail.episodes[0]), '需在来源平台解锁');
  assert.equal(buildResumeInfo(detail, { series_id: '7000001', vid_index: 1, currentTime: 35 }), null);
});

test('locked episode buttons stay disabled and cannot issue playback even if their handler is invoked', async () => {
  const calls = [];
  const detail = data('7000001').data;
  detail.episodes[0].locked = true;
  const ui = mount({
    getSeriesEpisodes: async () => ({ success: true, data: detail }),
    playSeries: async payload => { calls.push(payload); return { success: true }; },
  });
  try {
    await ui.flush();
    const locked = ui.nodes().find(node => node.type === 'button' && node.props.className?.startsWith('detail-episode'));
    assert.equal(locked.props.disabled, true);
    assert.match(locked.props['aria-label'], /需在来源平台解锁/);
    await locked.props.onClick();
    assert.deepEqual(calls, []);
    await ui.button('开始播放').props.onClick();
    assert.deepEqual(calls, [{ seriesId: '7000001', vidIndex: 2 }]);
  } finally { ui.unmount(); }
});

test('all locked episodes disable the primary action and show the source platform unlock guidance', async () => {
  let plays = 0;
  const detail = data('7000001').data;
  detail.episodes.forEach(episode => { episode.locked = true; });
  const ui = mount({
    getSeriesEpisodes: async () => ({ success: true, data: detail }),
    playSeries: async () => { plays++; return { success: true }; },
  });
  try {
    await ui.flush();
    const primary = ui.button('开始播放');
    assert.equal(primary.props.disabled, true);
    assert.match(ui.text(), /这些分集需在来源平台解锁/);
    await primary.props.onClick();
    assert.equal(plays, 0);
  } finally { ui.unmount(); }
});
