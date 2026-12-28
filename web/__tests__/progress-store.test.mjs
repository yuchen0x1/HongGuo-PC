import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryBackend, createSafeStorage } from '../src/platform/web/storage.mjs';
import { createProgressStore, PROGRESS_STORAGE_KEY } from '../src/state/progress-store.mjs';
import { progressEntityId } from '../../src/core/models.mjs';

const FULL_KEY = `hongguo.web.v1.${PROGRESS_STORAGE_KEY}`;
const SERIES = { title: '测试短剧', coverUrl: 'https://img.example/a.jpg', totalEpisodes: 10 };

function makeStore(initial = {}) {
  const backend = createMemoryBackend(initial);
  const storage = createSafeStorage({ backend });
  let now = 1000;
  const store = createProgressStore({ storage, clock: () => now });
  return {
    backend,
    storage,
    store,
    tick(value) {
      now = value;
    },
  };
}

test('saveProgress 按 progressEntityId 存储，并写入 schemaVersion', () => {
  const { store, backend } = makeStore();
  const result = store.saveProgress({ seriesId: 's1', vid: 'v1', vidIndex: 1, positionSec: 42.34, durationSec: 120, series: SERIES });
  assert.equal(result.ok, true);
  assert.equal(result.progress.intent, 'sample');
  assert.equal(result.progress.updatedBy, 'web');
  assert.equal(result.progress.positionSec, 42.3);
  assert.equal(result.progress.completed, false);
  const entityId = progressEntityId('s1', 'v1');
  assert.equal(entityId, 'series:s1:episode:v1');
  const payload = JSON.parse(backend.getItem(FULL_KEY));
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.entries[entityId].positionSec, 42.3);
  assert.equal(payload.entries[entityId].updatedAt, 1000);
  // 不保存任何播放地址字段
  assert.equal(JSON.stringify(payload).includes('http'), true); // 仅封面 URL 来自 meta
  assert.equal('url' in payload.entries[entityId], false);
  assert.equal('sources' in payload, false);

  const stored = store.getProgress('s1', 'v1');
  assert.equal(stored.positionSec, 42.3);
});

test('续播位置由 computeResumePosition 计算：裁剪到 duration-1，completed 归零', () => {
  const { store, tick } = makeStore();
  store.saveProgress({ seriesId: 's1', vid: 'v1', positionSec: 500, durationSec: 100 });
  // 保存时位置被裁剪到 duration；续播位置再按 core 规则裁剪到 duration - 1
  assert.equal(store.getProgress('s1', 'v1').positionSec, 100);
  assert.equal(store.getResumePosition('s1', 'v1'), 99);

  tick(2000);
  store.saveProgress({ seriesId: 's1', vid: 'v2', positionSec: 30, durationSec: 100, completed: true });
  assert.equal(store.getProgress('s1', 'v2').completed, true);
  assert.equal(store.getProgress('s1', 'v2').positionSec, 100);
  assert.equal(store.getResumePosition('s1', 'v2'), 0);
  assert.equal(store.getResumePosition('s1', 'missing'), 0);
});

test('seek / reset 意图：seek 覆盖并记录 intent，reset 删除条目', () => {
  const { store, tick } = makeStore();
  store.saveProgress({ seriesId: 's1', vid: 'v1', positionSec: 10, durationSec: 100 });
  tick(1500);
  const seeked = store.saveProgress({ seriesId: 's1', vid: 'v1', positionSec: 60, durationSec: 100, intent: 'seek' });
  assert.equal(seeked.ok, true);
  assert.equal(seeked.progress.intent, 'seek');
  assert.equal(seeked.progress.positionSec, 60);
  assert.equal(store.getResumePosition('s1', 'v1'), 60);

  tick(1700);
  const reset = store.saveProgress({ seriesId: 's1', vid: 'v1', positionSec: 0, durationSec: 100, intent: 'reset' });
  assert.equal(reset.ok, true);
  assert.equal(reset.progress, null);
  assert.equal(store.getProgress('s1', 'v1'), null);
});

test('listContinue 仅包含未看完且有进度的条目，按更新时间倒序并附带标题/百分比', () => {
  const { store, tick } = makeStore();
  tick(1000);
  store.saveProgress({ seriesId: 's1', vid: 'v1', vidIndex: 1, positionSec: 30, durationSec: 120, series: SERIES });
  tick(3000);
  store.saveProgress({ seriesId: 's2', vid: 'v5', vidIndex: 5, positionSec: 60, durationSec: 120, series: { title: '第二部', coverUrl: '' } });
  tick(4000);
  store.saveProgress({ seriesId: 's1', vid: 'v2', vidIndex: 2, positionSec: 10, durationSec: 100 });
  tick(5000);
  store.saveProgress({ seriesId: 's3', vid: 'v1', positionSec: 50, durationSec: 100, completed: true });
  tick(6000);
  store.saveProgress({ seriesId: 's4', vid: 'v1', positionSec: 0, durationSec: 100 });

  const list = store.listContinue();
  assert.deepEqual(
    list.map((item) => `${item.seriesId}:${item.vid}`),
    ['s1:v2', 's2:v5', 's1:v1'],
  );
  const first = list[0];
  assert.equal(first.title, '测试短剧'); // 来自同剧其它条目的 meta
  assert.equal(first.percent, 10);
  assert.equal(first.ratio, 0.1);
  assert.equal(list[1].title, '第二部');
  assert.equal(list[1].percent, 50);
  assert.equal(list[2].vidIndex, 1);

  const limited = store.listContinue({ limit: 1 });
  assert.equal(limited.length, 1);
  assert.equal(limited[0].vid, 'v2');
});

test('getResumeForSeries / getLatestForSeries / getSeriesProgressMap', () => {
  const { store, tick } = makeStore();
  tick(1000);
  store.saveProgress({ seriesId: 's1', vid: 'v1', vidIndex: 1, positionSec: 20, durationSec: 100 });
  tick(2000);
  store.saveProgress({ seriesId: 's1', vid: 'v2', vidIndex: 2, positionSec: 40, durationSec: 100 });
  tick(3000);
  store.saveProgress({ seriesId: 's1', vid: 'v3', vidIndex: 3, positionSec: 100, durationSec: 100, completed: true });

  const map = store.getSeriesProgressMap('s1');
  assert.deepEqual(Object.keys(map).sort(), ['v1', 'v2', 'v3']);
  assert.equal(store.getLatestForSeries('s1').vid, 'v3');
  // 继续播放指针忽略已看完的 v3，选择最近未看完的 v2
  const resume = store.getResumeForSeries('s1');
  assert.equal(resume.vid, 'v2');
  assert.equal(resume.positionSec, 40);
  assert.equal(store.getResumeForSeries('s2'), null);
  assert.equal(store.getLatestForSeries('s2'), null);
});

test('removeEntry 与 removeSeries', () => {
  const { store, tick } = makeStore();
  store.saveProgress({ seriesId: 's1', vid: 'v1', positionSec: 10, durationSec: 100, series: SERIES });
  tick(2000);
  store.saveProgress({ seriesId: 's1', vid: 'v2', positionSec: 20, durationSec: 100, series: SERIES });
  tick(3000);
  store.saveProgress({ seriesId: 's2', vid: 'v1', positionSec: 30, durationSec: 100, series: { title: '另一部' } });

  assert.equal(store.removeEntry('s1', 'v1').ok, true);
  assert.equal(store.getProgress('s1', 'v1'), null);
  assert.equal(store.removeEntry('s1', 'v1').removed, false);
  assert.equal(store.getProgress('s1', 'v2').positionSec, 20);

  const removed = store.removeSeries('s1');
  assert.equal(removed.ok, true);
  assert.equal(removed.removed, 1);
  assert.equal(store.getProgress('s1', 'v2'), null);
  assert.equal(store.getProgress('s2', 'v1').positionSec, 30);
  assert.equal(store.getMeta('s1').title, '');
});

test('损坏数据回退为空；忽略非法/已重置条目并保留合法条目', () => {
  const corrupted = makeStore({ [FULL_KEY]: 'not-json' });
  assert.equal(corrupted.store.listContinue().length, 0);

  const stored = {
    schemaVersion: 1,
    entries: {
      'series:s1:episode:v1': { seriesId: 's1', vid: 'v1', vidIndex: 1, positionSec: 25, durationSec: 100, completed: false, updatedAt: 10 },
      'series:s1:episode:v2': { seriesId: 's1', vid: 'v2', positionSec: 30, intent: 'reset', updatedAt: 20 },
      'series:s2:episode:v1': { seriesId: '', vid: 'v1', positionSec: 30 },
      bad: 'garbage',
    },
    meta: { s1: { title: '已保存标题', coverUrl: '', totalEpisodes: 4, updatedAt: 10 } },
  };
  const loaded = makeStore({ [FULL_KEY]: JSON.stringify(stored) });
  assert.equal(loaded.store.getProgress('s1', 'v1').positionSec, 25);
  assert.equal(loaded.store.getProgress('s1', 'v2'), null);
  assert.equal(loaded.store.listContinue().length, 1);
  assert.equal(loaded.store.listContinue()[0].title, '已保存标题');
});

test('落盘失败时回滚并返回 STORAGE_ERROR；缺少标识返回 VALIDATION_ERROR', () => {
  const backend = createMemoryBackend();
  const storage = createSafeStorage({ backend });
  const store = createProgressStore({ storage });
  assert.equal(store.saveProgress({ seriesId: '', vid: 'v1' }).error.code, 'VALIDATION_ERROR');
  assert.equal(store.saveProgress({ seriesId: 's1', vid: '' }).error.code, 'VALIDATION_ERROR');

  backend.setItem = () => {
    throw new Error('QuotaExceededError');
  };
  const result = store.saveProgress({ seriesId: 's1', vid: 'v1', positionSec: 10, durationSec: 100 });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'STORAGE_ERROR');
  assert.equal(store.getProgress('s1', 'v1'), null);
});

test('subscribe 在保存时通知，取消后不再通知', () => {
  const { store } = makeStore();
  let calls = 0;
  const unsubscribe = store.subscribe(() => {
    calls += 1;
  });
  store.saveProgress({ seriesId: 's1', vid: 'v1', positionSec: 10, durationSec: 100 });
  assert.equal(calls, 1);
  const snapshot = store.getSnapshot();
  store.saveProgress({ seriesId: 's1', vid: 'v1', positionSec: 20, durationSec: 100 });
  assert.equal(calls, 2);
  assert.notEqual(store.getSnapshot(), snapshot);
  unsubscribe();
  store.removeEntry('s1', 'v1');
  assert.equal(calls, 2);
});
