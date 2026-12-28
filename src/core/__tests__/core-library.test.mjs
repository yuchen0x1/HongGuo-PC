// 共享核心测试：收藏 / 追剧 / 管理 / 墓碑（src/core/library.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  isActiveLibraryItem,
  isTrackedLibraryItem,
  setFavorite,
  setFollowed,
  setManaged,
  tombstoneLibraryItem,
} from '../library.mjs';
import { normalizeLibraryItem } from '../models.mjs';

const baseItem = Object.freeze({
  seriesId: '1001',
  title: '测试剧',
  coverUrl: 'https://example.com/cover.jpg',
  favorite: false,
  followed: false,
  managed: false,
  tombstone: false,
  updatedAt: 1000,
});

test('setFavorite：布尔化、更新 updatedAt、返回新对象且不修改入参', () => {
  const next = setFavorite(baseItem, true, { now: 2000 });
  assert.deepEqual(next, { ...baseItem, favorite: true, updatedAt: 2000 });
  assert.notEqual(next, baseItem);
  assert.equal(baseItem.favorite, false);
  assert.equal(baseItem.updatedAt, 1000);
  assert.equal(setFavorite(baseItem, 0, { now: 3000 }).favorite, false);
  assert.equal(setFavorite(baseItem, 'yes', { now: 3000 }).favorite, true);
  assert.equal(setFavorite(baseItem, 'false', { now: 3000 }).favorite, false);
  assert.equal(setFavorite(baseItem, 1, { now: 3000 }).favorite, true);
});

test('setFollowed / setManaged：独立字段互不影响', () => {
  const followed = setFollowed(baseItem, true, { now: 2000 });
  assert.equal(followed.followed, true);
  assert.equal(followed.favorite, false);
  assert.equal(followed.managed, false);
  const managed = setManaged(followed, true, { now: 2500 });
  assert.equal(managed.managed, true);
  assert.equal(managed.followed, true);
  assert.equal(managed.updatedAt, 2500);
  assert.equal(followed.updatedAt, 2000);
  assert.equal(followed.managed, false);
});

test('未提供 now 时保留原 updatedAt，不隐式读取系统时间', () => {
  const next = setFavorite(baseItem, true);
  assert.equal(next.updatedAt, 1000);
  const invalidNow = setFavorite(baseItem, true, { now: 'abc' });
  assert.equal(invalidNow.updatedAt, 0);
  const withTime = setFavorite(baseItem, true, { now: 1700000000000 });
  assert.equal(withTime.updatedAt, 1700000000000);
});

test('对原始/缺失输入归一化后操作，不抛异常', () => {
  const next = setFollowed({ series_id: 9, followed: 'false' }, true, { now: 5 });
  assert.deepEqual(next, normalizeLibraryItem({ seriesId: '9', followed: true, updatedAt: 5 }));
  const fromNull = setManaged(null, true, { now: 1 });
  assert.deepEqual(fromNull, normalizeLibraryItem({ managed: true, updatedAt: 1 }));
  assert.equal(fromNull.seriesId, '');
});

test('tombstoneLibraryItem：置墓碑并保留其余字段与布尔值', () => {
  const favorited = setFavorite(baseItem, true, { now: 2000 });
  const removed = tombstoneLibraryItem(favorited, { now: 5000 });
  assert.equal(removed.tombstone, true);
  assert.equal(removed.favorite, true);
  assert.equal(removed.title, '测试剧');
  assert.equal(removed.updatedAt, 5000);
  assert.equal(favorited.tombstone, false);
  assert.equal(favorited.updatedAt, 2000);
  const keepTime = tombstoneLibraryItem(favorited);
  assert.equal(keepTime.updatedAt, 2000);
  assert.equal(tombstoneLibraryItem(null).tombstone, true);
  assert.deepEqual(Object.keys(tombstoneLibraryItem(null)).sort(), Object.keys(normalizeLibraryItem(null)).sort());
});

test('isActiveLibraryItem：墓碑与非对象均不活跃', () => {
  assert.equal(isActiveLibraryItem(baseItem), true);
  assert.equal(isActiveLibraryItem({ tombstone: false }), true);
  assert.equal(isActiveLibraryItem(tombstoneLibraryItem(baseItem, { now: 1 })), false);
  assert.equal(isActiveLibraryItem({ tombstone: true }), false);
  assert.equal(isActiveLibraryItem(null), false);
  assert.equal(isActiveLibraryItem(undefined), false);
  assert.equal(isActiveLibraryItem('x'), false);
  assert.equal(isActiveLibraryItem({}), true);
});

test('isTrackedLibraryItem：有任一用户动作且未删除', () => {
  assert.equal(isTrackedLibraryItem(baseItem), false);
  assert.equal(isTrackedLibraryItem({ ...baseItem, followed: true }), true);
  assert.equal(isTrackedLibraryItem({ ...baseItem, managed: true }), true);
  assert.equal(isTrackedLibraryItem({ ...baseItem, favorite: true, tombstone: true }), false);
  assert.equal(isTrackedLibraryItem(null), false);
});

test('确定性：相同输入与相同 now 产生深相等结果', () => {
  const a = setFavorite(baseItem, true, { now: 2000 });
  const b = setFavorite({ ...baseItem }, true, { now: 2000 });
  assert.deepEqual(a, b);
  assert.notEqual(a, b);
});
