import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { transformSync } from 'esbuild';
import * as feedCache from '../feedCache.mjs';
import { playRecommendedDrama, waitForRequest } from '../randomDramaModel.mjs';

const code = transformSync(fs.readFileSync(new URL('../Home.jsx', import.meta.url), 'utf8'), { loader: 'jsx', format: 'cjs' }).code;
const components = Object.fromEntries(['PageHeader', 'SectionHeader', 'PosterCard', 'Badge', 'Button', 'EmptyState', 'Skeleton', 'ProgressBar', 'Chip'].map(name => [name, name]));
const item = { series_id: '7000001', series_title: '接口剧集', cover: 'https://example.invalid/cover.jpg', episode_count: 12, rank: 2, heat: '接口热度' };
const historyRow = { ...item, vid_index: 3, total: 12, currentTime: 35, hasUpdates: true, unreadEpisodes: 2, sequels: [{ series_id: '7000002' }] };

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function mount(api = {}, options = {}) {
  feedCache.clearFeedCache();
  const slots = [];
  const navigations = [];
  const subscriptions = new Map();
  let cursor = 0;
  let dirty = false;
  let tree;
  let effects = [];
  let props = { active: true, onNavigate: (...args) => navigations.push(args) };
  const sameDependencies = (before, after) => before && after && before.length === after.length && after.every((value, index) => Object.is(value, before[index]));
  const react = {
    createElement: (type, attributes, ...children) => ({ type, props: { ...attributes, children } }),
    useState(initial) {
      const stateIndex = cursor++;
      if (!(stateIndex in slots)) slots[stateIndex] = typeof initial === 'function' ? initial() : initial;
      return [slots[stateIndex], value => {
        const next = typeof value === 'function' ? value(slots[stateIndex]) : value;
        if (!Object.is(slots[stateIndex], next)) { slots[stateIndex] = next; dirty = true; }
      }];
    },
    useRef(initial) { const stateIndex = cursor++; return slots[stateIndex] ||= { current: initial }; },
    useMemo(callback, dependencies) {
      const stateIndex = cursor++;
      if (!slots[stateIndex] || !sameDependencies(slots[stateIndex].dependencies, dependencies)) slots[stateIndex] = { dependencies, value: callback() };
      return slots[stateIndex].value;
    },
    useCallback(callback, dependencies) { return react.useMemo(() => callback, dependencies); },
    useEffect(effect, dependencies) {
      const stateIndex = cursor++;
      if (!slots[stateIndex] || !sameDependencies(slots[stateIndex].dependencies, dependencies)) {
        const previous = slots[stateIndex];
        slots[stateIndex] = { dependencies };
        effects.push(() => { previous?.cleanup?.(); slots[stateIndex].cleanup = effect(); });
      }
    },
  };
  const nativeApi = {
    getWatchHistory: async () => ({ success: true, results: [] }),
    getDownloadTasks: async () => [],
    getQueueStatus: async () => ({ downloading: 0 }),
    browseList: async () => ({ success: true, results: [item] }),
    ...api,
  };
  for (const name of ['onWatchHistoryUpdated', 'onDownloadTaskAdded', 'onDownloadCompleted', 'onDownloadFailed', 'onDownloadStopped', 'onDownloadQueueChanged', 'onDownloadProgress']) {
    nativeApi[name] = callback => { subscriptions.set(name, callback); return () => subscriptions.delete(name); };
  }
  const library = { readLocalLibrary: () => ({ items: options.favorites || [], error: '' }), subscribeLocalLibrary: () => () => {} };
  const module = { exports: {} };
  const localRequire = specifier => {
    if (specifier === 'react') return react;
    if (specifier === '../ui/index.js') return components;
    if (specifier === '../localLibrary') return library;
    if (specifier === './feedCache.mjs') return feedCache;
    if (specifier === './randomDramaModel.mjs') return { playRecommendedDrama, waitForRequest };
    if (specifier === './icons') return Object.fromEntries(['Download', 'Film', 'Play', 'RefreshCw', 'Search'].map(name => [name, name]));
    if (specifier.endsWith('.css')) return {};
    throw new Error(`Unexpected import: ${specifier}`);
  };
  new Function('require', 'module', 'exports', 'window', code)(localRequire, module, module.exports, { electronAPI: nativeApi, addEventListener() {} });
  function render() {
    cursor = 0;
    dirty = false;
    tree = module.exports.default(props);
    const pending = effects;
    effects = [];
    pending.forEach(effect => effect());
  }
  function nodes(value) {
    if (Array.isArray(value)) return value.flatMap(nodes);
    if (!value || typeof value !== 'object') return [];
    return [value, ...nodes(value.props?.children), ...nodes(value.props?.actions), ...nodes(value.props?.action), ...nodes(value.props?.badge)];
  }
  function text(value) {
    if (Array.isArray(value)) return value.map(text).join('');
    if (typeof value === 'string' || typeof value === 'number') return String(value);
    if (!value || typeof value !== 'object') return '';
    return [value.props?.title, value.props?.description, text(value.props?.children)].filter(Boolean).join(' ');
  }
  render();
  return {
    navigations,
    nodes: () => nodes(tree),
    text: () => nodes(tree).map(text).join(' '),
    button: label => nodes(tree).find(node => ['Button', 'button'].includes(node.type) && text(node).includes(label)),
    classNode: className => nodes(tree).find(node => node.props.className === className),
    async flush() { for (let turn = 0; turn < 40; turn++) { await Promise.resolve(); if (dirty) render(); } },
    update(patch) { props = { ...props, ...patch }; render(); },
    emit(name, payload) { subscriptions.get(name)?.(payload); },
    unmount() { slots.forEach(slot => slot?.cleanup?.()); feedCache.clearFeedCache(); },
  };
}

test('home composes shared headings and real posters without changing the catalog request', async () => {
  const requests = [];
  const ui = mount({ browseList: async request => { requests.push(request); return { success: true, results: [item] }; } });
  try {
    await ui.flush();
    assert.deepEqual(requests, [{ source: 'hongguo', category: 'hot-drama', page: 1, catalogChannel: 'app', forceRefresh: false }]);
    assert.equal(ui.nodes().find(node => node.type === 'PageHeader').props.titleId, 'home-title');
    assert.equal(ui.nodes().filter(node => node.type === 'SectionHeader').length, 4);
    const poster = ui.nodes().find(node => node.type === 'PosterCard');
    assert.equal(poster.props.title, item.series_title);
    assert.equal(poster.props.cover, item.cover);
    assert.equal(poster.props.onClick, undefined);
    ui.button('搜索与下载').props.onClick();
    assert.deepEqual(ui.navigations, [['download']]);
  } finally { ui.unmount(); }
});

test('home keeps direct hot playback separate from its series detail action', async () => {
  const calls = [];
  const ui = mount({
    searchResolve: async seriesId => { calls.push(['resolve', seriesId]); return { success: true, data: { series_id: seriesId, episodes: [{ vid_index: 1 }] } }; },
    playSeries: async payload => { calls.push(['play', payload]); return { success: true }; },
  });
  try {
    await ui.flush();
    ui.nodes().find(node => node.props.className === 'home-hot-detail').props.onClick();
    assert.deepEqual(calls, []);
    assert.deepEqual(ui.navigations, [['detail', { seriesId: item.series_id }]]);
    await ui.classNode('home-hot-card').props.onClick();
    await ui.flush();
    assert.deepEqual(calls, [['resolve', item.series_id], ['play', { seriesId: item.series_id, vidIndex: 1, resume: false }]]);
    assert.deepEqual(ui.navigations.at(-1), ['player']);
  } finally { ui.unmount(); }
});

test('home history playback preserves resume payload, acknowledgements and bounded progress values', async () => {
  const calls = [];
  const ui = mount({
    getWatchHistory: async () => ({ success: true, results: [historyRow] }),
    playSeries: async payload => { calls.push(['play', payload]); return { success: true }; },
    acknowledgeWatchUpdates: async (...args) => { calls.push(['acknowledge', ...args]); },
  });
  try {
    await ui.flush();
    const progress = ui.nodes().find(node => node.type === 'ProgressBar' && node.props.className === 'home-continue-progress');
    assert.ok(progress.props.value >= 0 && progress.props.value <= 100);
    assert.equal(progress.props.label, `${historyRow.series_title}观看进度`);
    await ui.classNode('home-continue-card').props.onClick();
    assert.deepEqual(calls, [
      ['play', { seriesId: historyRow.series_id, vidIndex: 3, resume: true }],
      ['acknowledge', historyRow.series_id, { total: 12, sequelIds: ['7000002'] }],
    ]);
    assert.deepEqual(ui.navigations, [['player']]);
    ui.button('剧集详情').props.onClick();
    assert.deepEqual(ui.navigations.at(-1), ['detail', { seriesId: historyRow.series_id }]);
  } finally { ui.unmount(); }
});

test('home download progress remains event-driven and progress components stay outside native buttons', async () => {
  const ui = mount({ getDownloadTasks: async () => [{ id: 'task-1', title: '当前分集', status: 'pending', progress: 10 }] });
  try {
    await ui.flush();
    ui.emit('onDownloadProgress', { id: 'task-1', progress: 65, receivedBytes: 2048 });
    await ui.flush();
    const progress = ui.nodes().find(node => node.type === 'ProgressBar' && node.props.className === 'home-task-progress');
    assert.equal(progress.props.value, 65);
    assert.match(ui.text(), /65% · 2.0 KB/);
    const invalidButton = ui.nodes().find(node => node.type === 'button' && JSON.stringify(node.props.children).includes('ProgressBar'));
    assert.equal(invalidButton, undefined);
    ui.nodes().find(node => node.type === 'button' && node.props.className?.startsWith('home-task ')).props.onClick();
    assert.deepEqual(ui.navigations, [['manager']]);
  } finally { ui.unmount(); }
});

test('home refresh failure retains real cached posters and late playback cannot navigate away from another page', async () => {
  const playback = deferred();
  let requests = 0;
  const ui = mount({
    browseList: async () => ++requests === 1 ? { success: true, results: [item] } : { success: false, error: '真实接口刷新失败' },
    getWatchHistory: async () => ({ success: true, results: [historyRow] }),
    playSeries: () => playback.promise,
  });
  try {
    await ui.flush();
    await ui.button('刷新').props.onClick();
    await ui.flush();
    assert.equal(ui.nodes().find(node => node.type === 'PosterCard').props.title, item.series_title);
    assert.match(ui.text(), /刷新失败，仍显示上次加载的热播榜单/);
    const playing = ui.classNode('home-continue-card').props.onClick();
    await ui.flush();
    assert.equal(ui.classNode('home-hot-card').props.disabled, true);
    ui.update({ active: false });
    playback.resolve({ success: true });
    await playing;
    assert.deepEqual(ui.navigations, []);
  } finally { ui.unmount(); }
});

for (const departure of ['inactive', 'unmount']) test(`home hot playback stops after a pending resolve when the page becomes ${departure}`, async () => {
  const resolved = deferred();
  const calls = [];
  const ui = mount({
    searchResolve: seriesId => { calls.push(['resolve', seriesId]); return resolved.promise; },
    getPlaybackPosition: async seriesId => { calls.push(['position', seriesId]); return null; },
    playSeries: async payload => { calls.push(['play', payload]); return { success: true }; },
  });
  try {
    await ui.flush();
    const playing = ui.classNode('home-hot-card').props.onClick();
    assert.deepEqual(calls, [['resolve', item.series_id]]);
    if (departure === 'inactive') ui.update({ active: false });
    else ui.unmount();
    resolved.resolve({ success: true, data: { series_id: item.series_id, episodes: [{ vid_index: 1 }] } });
    await playing;
    await ui.flush();
    assert.deepEqual(calls, [['resolve', item.series_id]]);
    assert.deepEqual(ui.navigations, []);
  } finally { ui.unmount(); }
});

test('home hot playback stops before playSeries when saved progress arrives after leaving', async () => {
  const saved = deferred();
  const calls = [];
  const ui = mount({
    searchResolve: async seriesId => ({ success: true, data: { series_id: seriesId, episodes: [{ vid_index: 1 }] } }),
    getPlaybackPosition: seriesId => { calls.push(['position', seriesId]); return saved.promise; },
    playSeries: async payload => { calls.push(['play', payload]); return { success: true }; },
  });
  try {
    await ui.flush();
    const playing = ui.classNode('home-hot-card').props.onClick();
    await ui.flush();
    assert.deepEqual(calls, [['position', item.series_id]]);
    ui.update({ active: false });
    saved.resolve({ vid_index: 1, currentTime: 20 });
    await playing;
    await ui.flush();
    assert.deepEqual(calls, [['position', item.series_id]]);
    assert.deepEqual(ui.navigations, []);
  } finally { ui.unmount(); }
});

test('home renders honest empty and loading states and retains local-favorite labels', async () => {
  const pending = deferred();
  const loading = mount({ browseList: () => pending.promise });
  try {
    assert.ok(loading.nodes().some(node => node.type === 'Skeleton'));
    assert.ok(loading.nodes().some(node => node.props.role === 'status'));
    pending.resolve({ success: true, results: [item] });
    await loading.flush();
    assert.ok(loading.nodes().some(node => node.type === 'EmptyState' && node.props.title === '还没有观看记录'));
    assert.ok(loading.nodes().some(node => node.type === 'EmptyState' && node.props.title === '暂无下载任务'));
  } finally { loading.unmount(); }
  const favorite = mount({}, { favorites: [{ id: item.series_id, title: item.series_title, favorite: true }] });
  try {
    await favorite.flush();
    assert.ok(favorite.nodes().some(node => node.type === 'Chip' && node.props.children.includes('本机收藏')));
  } finally { favorite.unmount(); }
});
