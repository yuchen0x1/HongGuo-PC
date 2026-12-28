// 共享核心测试：搜索关键词归一化、去重、排序与分页合并（src/core/search.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_SEARCH_PAGE_SIZE,
  dedupeSeries,
  MAX_SEARCH_PAGE_SIZE,
  mergeSearchResults,
  normalizeKeyword,
  sortSeries,
} from '../search.mjs';

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) freeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

test('normalizeKeyword：NFKC、全角/零宽/控制字符、空白压缩、小写与长度限制', () => {
  assert.equal(normalizeKeyword('  测试  剧集  '), '测试 剧集');
  assert.equal(normalizeKeyword('ＡＢＣ　第１集'), 'abc 第1集');
  assert.equal(normalizeKeyword('a\u200bb\ufeffc'), 'abc');
  assert.equal(normalizeKeyword('Hello\t\nWorld'), 'hello world');
  assert.equal(normalizeKeyword('A'.repeat(200)).length, 100);
  assert.equal(normalizeKeyword(undefined), '');
  assert.equal(normalizeKeyword(null), '');
  assert.equal(normalizeKeyword(123), '');
  assert.equal(normalizeKeyword({}), '');
  assert.equal(normalizeKeyword('   '), '');
  assert.equal(normalizeKeyword('x'.repeat(100)).length, 100);
  assert.equal(normalizeKeyword('x'.repeat(101)).length, 100);
});

test('dedupeSeries：按 seriesId 合并字段并保持首次出现顺序', () => {
  const input = freeze([
    { seriesId: 1, title: '', coverUrl: 'c1', totalEpisodes: 10, sourceIds: ['a'], updatedAt: 100, extra: 'x' },
    { seriesId: 2, title: '剧2', sourceIds: ['b'], updatedAt: 50 },
    { seriesId: '1', title: '剧1', summary: '简介', totalEpisodes: 12, sourceIds: ['b', 'a'], updatedAt: 200 },
    { title: '缺少ID' },
    { seriesId: 1, coverUrl: 'c2', summary: '', updatedAt: 150 },
  ]);
  const result = dedupeSeries(input);
  assert.equal(result.length, 2);
  assert.deepEqual(result.map(series => series.seriesId), ['1', '2']);
  assert.deepEqual(result[0], {
    seriesId: '1',
    title: '剧1',
    coverUrl: 'c1',
    summary: '简介',
    totalEpisodes: 12,
    sourceIds: ['a', 'b'],
    updatedAt: 200,
  });
  assert.deepEqual(result[1], {
    seriesId: '2',
    title: '剧2',
    coverUrl: '',
    summary: '',
    totalEpisodes: 0,
    sourceIds: ['b'],
    updatedAt: 50,
  });
  assert.notEqual(result[0], input[0]);
  assert.equal(input[0].title, '');
  assert.deepEqual(dedupeSeries(null), []);
  assert.deepEqual(dedupeSeries([{ seriesId: '' }]), []);
});

test('sortSeries：确定性排序、稳定、默认顺序、不修改入参', () => {
  const items = freeze([
    { seriesId: 'b', title: '乙', updatedAt: 100, totalEpisodes: 5, score: 1 },
    { seriesId: 'a', title: '甲', updatedAt: 300, totalEpisodes: 20, score: 3 },
    { seriesId: 'c', title: '丙', updatedAt: 100, totalEpisodes: 1, score: 2 },
    { seriesId: 'd', title: '甲', updatedAt: 200, totalEpisodes: 5 },
  ]);
  assert.deepEqual(sortSeries(items).map(item => item.seriesId), ['a', 'd', 'b', 'c']);
  assert.deepEqual(sortSeries(items, { by: 'updatedAt', order: 'asc' }).map(item => item.seriesId), ['b', 'c', 'd', 'a']);
  // 码点顺序：丙(U+4E19) < 乙(U+4E59) < 甲(U+7532)
  assert.deepEqual(sortSeries(items, { by: 'title' }).map(item => item.seriesId), ['c', 'b', 'a', 'd']);
  assert.deepEqual(sortSeries(items, { by: 'title', order: 'desc' }).map(item => item.seriesId), ['a', 'd', 'b', 'c']);
  assert.deepEqual(sortSeries(items, { by: 'totalEpisodes' }).map(item => item.seriesId), ['a', 'b', 'd', 'c']);
  assert.deepEqual(sortSeries(items, { by: 'seriesId', order: 'asc' }).map(item => item.seriesId), ['a', 'b', 'c', 'd']);
  assert.deepEqual(sortSeries(items, { by: 'score' }).map(item => item.seriesId), ['a', 'c', 'b', 'd']);
  assert.deepEqual(sortSeries(items, { by: 'unknown-key' }).map(item => item.seriesId), ['a', 'd', 'b', 'c']);
  assert.deepEqual(sortSeries(items, { order: 'bogus' }).map(item => item.seriesId), ['a', 'd', 'b', 'c']);
  assert.deepEqual(items.map(item => item.seriesId), ['b', 'a', 'c', 'd']);
  assert.deepEqual(sortSeries(null), []);
  const stable = [{ seriesId: 'x', updatedAt: 1 }, { seriesId: 'y', updatedAt: 1 }, { seriesId: 'z', updatedAt: 1 }];
  assert.deepEqual(sortSeries(stable).map(item => item.seriesId), ['x', 'y', 'z']);
  assert.deepEqual(sortSeries(stable, { order: 'asc' }).map(item => item.seriesId), ['x', 'y', 'z']);
  // 非对象条目按空值处理且不抛异常
  assert.equal(sortSeries([null, { seriesId: 'a', updatedAt: 2 }]).length, 2);
});

test('mergeSearchResults：多来源扁平化、去重、排序与分页', () => {
  const sourceA = freeze([
    { seriesId: 's1', title: '一', updatedAt: 500, sourceIds: ['a'] },
    { seriesId: 's2', title: '二', updatedAt: 300, sourceIds: ['a'] },
    { seriesId: 's3', title: '三', updatedAt: 100, sourceIds: ['a'] },
  ]);
  const sourceB = freeze([
    { seriesId: 's2', title: '二', totalEpisodes: 30, sourceIds: ['b'], updatedAt: 300 },
    { seriesId: 's4', title: '四', updatedAt: 400, sourceIds: ['b'] },
    { seriesId: 's5', title: '五', updatedAt: 200, sourceIds: ['b'] },
  ]);
  const all = mergeSearchResults([sourceA, sourceB]);
  assert.deepEqual(all.map(series => series.seriesId), ['s1', 's4', 's2', 's5', 's3']);
  assert.deepEqual(all[2].sourceIds, ['a', 'b']);
  assert.equal(all[2].totalEpisodes, 30);

  const page1 = mergeSearchResults([sourceA, sourceB], { limit: 2 });
  assert.deepEqual(page1.map(series => series.seriesId), ['s1', 's4']);
  const page2 = mergeSearchResults([sourceA, sourceB], { limit: 2, page: 2 });
  assert.deepEqual(page2.map(series => series.seriesId), ['s2', 's5']);
  const page3 = mergeSearchResults([sourceA, sourceB], { limit: 2, page: 3 });
  assert.deepEqual(page3.map(series => series.seriesId), ['s3']);
  const page4 = mergeSearchResults([sourceA, sourceB], { limit: 2, page: 4 });
  assert.deepEqual(page4, []);
  const offset = mergeSearchResults([sourceA, sourceB], { limit: 2, offset: 1 });
  assert.deepEqual(offset.map(series => series.seriesId), ['s4', 's2']);
  assert.deepEqual(mergeSearchResults([sourceA, sourceB], { limit: 0 }), []);
  // 按 updatedAt 升序
  const ascending = mergeSearchResults([sourceA, sourceB], { by: 'updatedAt', order: 'asc', limit: 10 });
  assert.deepEqual(ascending.map(series => series.seriesId), ['s3', 's5', 's2', 's4', 's1']);
  // 按标题码点排序
  const byTitle = mergeSearchResults([sourceA, sourceB], { by: 'title', limit: 10 });
  assert.deepEqual(byTitle.map(series => series.seriesId), ['s1', 's3', 's2', 's5', 's4']);
});

test('mergeSearchResults：兼容单列表、默认分页大小、非法输入与确定性', () => {
  const many = Array.from({ length: 25 }, (_, index) => ({ seriesId: `id-${String(index).padStart(2, '0')}`, updatedAt: index }));
  const firstPage = mergeSearchResults(many);
  assert.equal(firstPage.length, DEFAULT_SEARCH_PAGE_SIZE);
  assert.equal(firstPage[0].seriesId, 'id-24');
  const all = mergeSearchResults(many, { limit: MAX_SEARCH_PAGE_SIZE });
  assert.equal(all.length, 25);
  assert.equal(mergeSearchResults(many, { limit: 1000 }).length, 25);
  assert.deepEqual(mergeSearchResults(null), []);
  assert.deepEqual(mergeSearchResults(undefined, { limit: 5 }), []);
  assert.deepEqual(mergeSearchResults([null, 'x', { seriesId: 'only', updatedAt: 1 }]).map(series => series.seriesId), ['only']);
  const a = mergeSearchResults([many, many], { limit: 200 });
  const b = mergeSearchResults([many, many], { limit: 200 });
  assert.deepEqual(a, b);
  assert.equal(a.length, 25);
});
