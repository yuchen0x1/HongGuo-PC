import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryBackend, createSafeStorage, STORAGE_PREFIX } from '../src/platform/web/storage.mjs';

test('STORAGE_PREFIX 固定为 hongguo.web.v1.', () => {
  assert.equal(STORAGE_PREFIX, 'hongguo.web.v1.');
});

test('setJson / getJson 使用命名空间前缀并完整往返', () => {
  const backend = createMemoryBackend();
  const storage = createSafeStorage({ backend });
  const write = storage.setJson('demo.v1', { a: 1, list: ['x', 'y'], ok: true });
  assert.deepEqual(write, { ok: true });
  assert.equal(backend.getItem('hongguo.web.v1.demo.v1'), JSON.stringify({ a: 1, list: ['x', 'y'], ok: true }));
  assert.deepEqual(storage.getJson('demo.v1', null), { a: 1, list: ['x', 'y'], ok: true });
  assert.equal(storage.fullKey('demo.v1'), 'hongguo.web.v1.demo.v1');
});

test('缺失 key 与损坏 JSON 回退到默认值', () => {
  const backend = createMemoryBackend({ 'hongguo.web.v1.broken': '{not json', 'hongguo.web.v1.nullv': 'null', 'hongguo.web.v1.empty': '' });
  const storage = createSafeStorage({ backend });
  assert.deepEqual(storage.getJson('missing', { fallback: true }), { fallback: true });
  assert.deepEqual(storage.getJson('broken', { fallback: true }), { fallback: true });
  assert.deepEqual(storage.getJson('nullv', { fallback: true }), { fallback: true });
  assert.deepEqual(storage.getJson('empty', { fallback: true }), { fallback: true });
  assert.equal(storage.getItem('broken'), '{not json');
});

test('容量异常被捕获：setItem / setJson 返回 STORAGE_ERROR 而不抛出', () => {
  const quotaBackend = {
    getItem: () => null,
    setItem: () => {
      const error = new Error('QuotaExceededError');
      error.name = 'QuotaExceededError';
      throw error;
    },
    removeItem: () => {},
  };
  const storage = createSafeStorage({ backend: quotaBackend });
  const result = storage.setItem('k', 'v');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'STORAGE_ERROR');
  const jsonResult = storage.setJson('k', { a: 1 });
  assert.equal(jsonResult.ok, false);
  assert.equal(jsonResult.code, 'STORAGE_ERROR');
  assert.equal(storage.getItem('k'), null);
});

test('读取异常被捕获：getItem 返回 null，getJson 回退默认值', () => {
  const throwingBackend = {
    getItem: () => {
      throw new Error('SecurityError');
    },
    setItem: () => {},
    removeItem: () => {
      throw new Error('SecurityError');
    },
  };
  const storage = createSafeStorage({ backend: throwingBackend });
  assert.equal(storage.getItem('k'), null);
  assert.deepEqual(storage.getJson('k', ['default']), ['default']);
  assert.equal(storage.removeItem('k'), false);
});

test('不可序列化的值返回 STORAGE_ERROR', () => {
  const backend = createMemoryBackend();
  const storage = createSafeStorage({ backend });
  const circular = {};
  circular.self = circular;
  const result = storage.setJson('circular', circular);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'STORAGE_ERROR');
  assert.equal(storage.getItem('circular'), null);
});

test('removeItem 删除命名空间内的 key', () => {
  const backend = createMemoryBackend({ 'hongguo.web.v1.temp': '1', other: '2' });
  const storage = createSafeStorage({ backend });
  assert.equal(storage.removeItem('temp'), true);
  assert.equal(backend.getItem('hongguo.web.v1.temp'), null);
  assert.equal(backend.getItem('other'), '2');
});
