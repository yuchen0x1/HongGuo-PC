import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryBackend, createSafeStorage } from '../src/platform/web/storage.mjs';
import { createLibraryStore, LIBRARY_SCHEMA_VERSION, LIBRARY_STORAGE_KEY } from '../src/state/library-store.mjs';

const FULL_KEY = `hongguo.web.v1.${LIBRARY_STORAGE_KEY}`;

function makeStore(initial = {}, options = {}) {
  const backend = createMemoryBackend(initial);
  const storage = createSafeStorage({ backend });
  let now = 1000;
  const clock = () => now;
  const store = createLibraryStore({ storage, clock });
  return {
    backend,
    storage,
    store,
    tick(value) {
      now = value;
    },
  };
}

const SERIES = { seriesId: 's1', title: '测试短剧', coverUrl: 'https://img.example/a.jpg', totalEpisodes: 12 };

test('存储 key 与 schemaVersion 明确', () => {
  assert.equal(LIBRARY_STORAGE_KEY, 'library.v1');
  assert.equal(LIBRARY_SCHEMA_VERSION, 1);
  const { backend, store } = makeStore();
  assert.equal(store.listFavorites().length, 0);
  store.setFavorite(SERIES, true);
  const raw = JSON.parse(backend.getItem(FULL_KEY));
  assert.equal(raw.schemaVersion, 1);
  assert.equal(raw.items['library:s1'].favorite, true);
});

test('收藏：设置/取消/切换，落盘后可被新 store 读取', () => {
  const { store, backend, tick } = makeStore();
  const set = store.setFavorite(SERIES, true);
  assert.equal(set.ok, true);
  assert.equal(set.item.favorite, true);
  assert.equal(store.isFavorite('s1'), true);
  assert.equal(store.isFollowed('s1'), false);
  assert.equal(store.listFavorites().length, 1);
  assert.equal(store.listFavorites()[0].title, '测试短剧');

  tick(2000);
  const toggled = store.toggleFavorite(SERIES);
  assert.equal(toggled.ok, true);
  assert.equal(toggled.item, null);
  assert.equal(store.isFavorite('s1'), false);
  assert.equal(store.listFavorites().length, 0);
  // 全部标记为 false 后条目被删除
  assert.equal(JSON.parse(backend.getItem(FULL_KEY)).items['library:s1'], undefined);

  tick(3000);
  store.setFollowed(SERIES, true);
  const reopened = createLibraryStore({ storage: createSafeStorage({ backend: createMemoryBackend({ [FULL_KEY]: backend.getItem(FULL_KEY) }) }) });
  assert.equal(reopened.isFollowed('s1'), true);
  assert.equal(reopened.isFavorite('s1'), false);
  assert.equal(reopened.listFollowed().length, 1);
});

test('收藏与追剧独立存在：取消收藏保留追剧，取消追剧后条目移除', () => {
  const { store } = makeStore();
  store.setFavorite(SERIES, true);
  store.setFollowed(SERIES, true);
  const item = store.getItem('s1');
  assert.equal(item.favorite, true);
  assert.equal(item.followed, true);
  assert.equal(store.listFavorites().length, 1);
  assert.equal(store.listFollowed().length, 1);

  store.setFavorite(SERIES, false);
  assert.equal(store.isFavorite('s1'), false);
  assert.equal(store.isFollowed('s1'), true);
  assert.equal(store.getItem('s1').favorite, false);

  store.setFollowed(SERIES, false);
  assert.equal(store.getItem('s1'), null);
});

test('记住标题/封面：仅传 seriesId 更新时保留已有标题与封面', () => {
  const { store } = makeStore();
  store.setFavorite(SERIES, true);
  store.setFollowed({ seriesId: 's1' }, true);
  const item = store.getItem('s1');
  assert.equal(item.title, '测试短剧');
  assert.equal(item.coverUrl, 'https://img.example/a.jpg');
  assert.equal(item.favorite, true);
  assert.equal(item.followed, true);
});

test('缺少短剧标识时返回 VALIDATION_ERROR，不写入', () => {
  const { store, backend } = makeStore();
  assert.equal(store.setFavorite({}, true).ok, false);
  assert.equal(store.setFavorite({}, true).error.code, 'VALIDATION_ERROR');
  assert.equal(store.setFollowed(null, true).ok, false);
  assert.equal(backend.getItem(FULL_KEY), null);
});

test('观看历史：按剧记录最近观看并排序，可移除；merged meta', () => {
  const { store, tick } = makeStore();
  tick(5000);
  const first = store.recordWatch(SERIES, { vid: 'v1', vidIndex: 1 });
  assert.equal(first.ok, true);
  assert.equal(first.entry.lastVid, 'v1');
  assert.equal(first.entry.lastVidIndex, 1);
  assert.equal(first.entry.lastPlayedAt, 5000);
  assert.equal(first.entry.source, 'web');

  tick(6000);
  store.recordWatch({ seriesId: 's2', title: '第二部', coverUrl: '' }, { vid: 'v9', vidIndex: 9 });
  tick(7000);
  store.recordWatch(SERIES, { vid: 'v2', vidIndex: 2 });

  const history = store.listHistory();
  assert.equal(history.length, 2);
  assert.equal(history[0].seriesId, 's1');
  assert.equal(history[0].lastVid, 'v2');
  assert.equal(history[0].title, '测试短剧');
  assert.equal(history[0].lastPlayedAt, 7000);
  assert.equal(history[1].seriesId, 's2');
  assert.equal(store.getHistory('s1').lastVid, 'v2');

  const removed = store.removeHistory('s2');
  assert.equal(removed.ok, true);
  assert.equal(store.listHistory().length, 1);
  assert.equal(store.removeHistory('s2').removed, false);
});

test('损坏数据回退为空资料库；非法/墓碑/未跟踪条目被忽略', () => {
  const corrupted = makeStore({ [FULL_KEY]: '{broken json' });
  assert.equal(corrupted.store.listFavorites().length, 0);
  assert.equal(corrupted.store.listHistory().length, 0);
  // 损坏后仍可正常写入并恢复
  assert.equal(corrupted.store.setFavorite(SERIES, true).ok, true);
  assert.equal(corrupted.store.isFavorite('s1'), true);

  const dirty = {
    schemaVersion: 1,
    items: {
      'library:s1': { seriesId: 's1', title: 'A', favorite: true, updatedAt: 10 },
      'library:s2': { seriesId: 's2', title: 'B', favorite: true, tombstone: true, updatedAt: 20 },
      'library:s3': { seriesId: 's3', title: 'C', favorite: false, followed: false, updatedAt: 30 },
      'library:s4': { title: '缺少 ID', favorite: true },
      'library:s5': 'not-an-object',
    },
    history: {
      s1: { seriesId: 's1', lastVid: 'v1', lastVidIndex: 1, lastPlayedAt: 100, extra: 'ignored' },
      bad: { seriesId: '', lastVid: 'v1' },
    },
    meta: { s1: { title: 'A', coverUrl: 'https://img/a.jpg', totalEpisodes: 8 }, s2: 'garbage' },
  };
  const loaded = makeStore({ [FULL_KEY]: JSON.stringify(dirty) });
  assert.deepEqual(
    loaded.store.listFavorites().map((item) => item.seriesId),
    ['s1'],
  );
  assert.equal(loaded.store.getItem('s2'), null);
  assert.equal(loaded.store.getItem('s3'), null);
  assert.equal(loaded.store.getItem('s4'), null);
  assert.equal(loaded.store.listHistory().length, 1);
  assert.equal(loaded.store.listHistory()[0].title, 'A');
  assert.equal(loaded.store.getMeta('s2').title, '');
});

test('落盘失败时回滚内存状态并返回 STORAGE_ERROR', () => {
  const backend = createMemoryBackend();
  const storage = createSafeStorage({ backend });
  const store = createLibraryStore({ storage, clock: () => 1000 });
  backend.setItem = () => {
    const error = new Error('QuotaExceededError');
    error.name = 'QuotaExceededError';
    throw error;
  };
  const result = store.setFavorite(SERIES, true);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'STORAGE_ERROR');
  assert.equal(store.isFavorite('s1'), false);
  assert.equal(store.listFavorites().length, 0);
});

test('subscribe 在变更时通知，取消订阅后不再通知', () => {
  const { store } = makeStore();
  let count = 0;
  const unsubscribe = store.subscribe(() => {
    count += 1;
  });
  store.setFavorite(SERIES, true);
  const snapshotAfterFirst = store.getSnapshot();
  assert.equal(count, 1);
  store.setFavorite(SERIES, true);
  assert.equal(count, 2);
  assert.notEqual(store.getSnapshot(), snapshotAfterFirst);
  unsubscribe();
  store.setFollowed(SERIES, true);
  assert.equal(count, 2);
});
