import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryBackend, createSafeStorage } from '../src/platform/web/storage.mjs';
import { createSettingsStore, SETTINGS_STORAGE_KEY } from '../src/state/settings-store.mjs';
import { DEFAULT_SETTINGS, SYNCABLE_SETTING_KEYS } from '../../src/core/settings.mjs';

const FULL_KEY = `hongguo.web.v1.${SETTINGS_STORAGE_KEY}`;

function makeStore(initial = {}) {
  const backend = createMemoryBackend(initial);
  const storage = createSafeStorage({ backend });
  const store = createSettingsStore({ storage, clock: () => 123456 });
  return { backend, storage, store };
}

test('空存储时返回 core 默认设置', () => {
  assert.equal(SETTINGS_STORAGE_KEY, 'settings.v1');
  const { store } = makeStore();
  const settings = store.getSnapshot();
  assert.equal(settings.schemaVersion, DEFAULT_SETTINGS.schemaVersion);
  assert.equal(settings.locale, 'zh-CN');
  assert.equal(settings.theme, 'system');
  assert.deepEqual(settings.playback, { autoNext: true, defaultQuality: 'auto', volume: 1 });
  assert.equal(store.get(), settings);
});

test('applyPatch 应用白名单字段并落盘，可被新 store 读取', () => {
  const { store, backend } = makeStore();
  const result = store.applyPatch({ theme: 'dark', playback: { autoNext: false, defaultQuality: '720p' } });
  assert.equal(result.ok, true);
  assert.equal(result.settings.theme, 'dark');
  assert.equal(result.settings.playback.autoNext, false);
  assert.equal(result.settings.playback.defaultQuality, '720p');
  // 返回新对象，不修改旧快照
  assert.equal(store.get().theme, 'dark');

  const payload = JSON.parse(backend.getItem(FULL_KEY));
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.savedAt, 123456);
  assert.equal(payload.settings.theme, 'dark');

  const reopenedBackend = createMemoryBackend({ [FULL_KEY]: backend.getItem(FULL_KEY) });
  const reopened = createSettingsStore({ storage: createSafeStorage({ backend: reopenedBackend }) });
  assert.equal(reopened.getSnapshot().theme, 'dark');
  assert.equal(reopened.getSnapshot().playback.defaultQuality, '720p');
  assert.equal(reopened.getSnapshot().playback.autoNext, false);
});

test('非法值被忽略：theme / defaultQuality / autoNext 保持原值', () => {
  const { store } = makeStore();
  const result = store.applyPatch({ theme: 'neon', playback: { autoNext: 'yes', defaultQuality: '4k' } });
  assert.equal(result.ok, true);
  assert.equal(result.settings.theme, 'system');
  assert.equal(result.settings.playback.autoNext, true);
  assert.equal(result.settings.playback.defaultQuality, 'auto');
});

test('设备本地字段与未知字段被忽略且不报错', () => {
  const { store, backend } = makeStore();
  const result = store.applyPatch({
    proxy: 'http://127.0.0.1:7890',
    downloadDirectory: 'D:/downloads',
    windowBounds: { width: 1200, height: 800 },
    closeToTray: true,
    somethingUnknown: 'x',
    playback: { autoNext: false },
  });
  assert.equal(result.ok, true);
  assert.equal(result.settings.playback.autoNext, false);
  assert.equal('proxy' in result.settings, false);
  assert.equal('downloadDirectory' in result.settings, false);
  assert.equal('windowBounds' in result.settings, false);
  assert.equal('somethingUnknown' in result.settings, false);
  const stored = JSON.parse(backend.getItem(FULL_KEY)).settings;
  assert.equal('proxy' in stored, false);
  assert.equal('downloadDirectory' in stored, false);
});

test('损坏数据回退默认值；旧版扁平设置被 migrateSettings 迁移', () => {
  const corrupted = makeStore({ [FULL_KEY]: '{broken' });
  assert.equal(corrupted.store.getSnapshot().theme, 'system');
  assert.equal(corrupted.store.getSnapshot().locale, 'zh-CN');

  const legacy = makeStore({ [FULL_KEY]: JSON.stringify({ theme: 'dark', autoNext: false, defaultQuality: '1080p', schemaVersion: 0 }) });
  const migrated = legacy.store.getSnapshot();
  assert.equal(migrated.theme, 'dark');
  assert.equal(migrated.playback.autoNext, false);
  assert.equal(migrated.playback.defaultQuality, '1080p');
  assert.equal(migrated.schemaVersion, 1);
});

test('落盘失败时回滚并返回 STORAGE_ERROR', () => {
  const backend = createMemoryBackend();
  const storage = createSafeStorage({ backend });
  const store = createSettingsStore({ storage });
  backend.setItem = () => {
    throw new Error('QuotaExceededError');
  };
  const result = store.applyPatch({ theme: 'dark' });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'STORAGE_ERROR');
  assert.equal(store.getSnapshot().theme, 'system');

  const resetResult = store.reset();
  assert.equal(resetResult.ok, false);
});

test('reset 恢复默认值并写入存储；pickSyncable 只含白名单字段', () => {
  const { store, backend } = makeStore();
  store.applyPatch({ theme: 'light', playback: { defaultQuality: '480p' } });
  const reset = store.reset();
  assert.equal(reset.ok, true);
  assert.equal(store.getSnapshot().theme, 'system');
  assert.equal(store.getSnapshot().playback.defaultQuality, 'auto');
  const stored = JSON.parse(backend.getItem(FULL_KEY)).settings;
  assert.equal(stored.theme, 'system');

  store.applyPatch({ theme: 'dark', playback: { defaultQuality: '720p' } });
  const syncable = store.pickSyncable();
  assert.equal(syncable.theme, 'dark');
  assert.equal(syncable.playback.defaultQuality, '720p');
  assert.equal('schemaVersion' in syncable, false);
  assert.equal('proxy' in syncable, false);
  assert.deepEqual(Object.keys(syncable), ['locale', 'theme', 'playback', 'downloads', 'notifications']);
  assert.equal(SYNCABLE_SETTING_KEYS.includes('theme'), true);

  const validation = store.validatePatch({ theme: 'neon' });
  assert.equal(validation.valid, false);
});

test('subscribe 在变更时通知，取消后不再通知', () => {
  const { store } = makeStore();
  let calls = 0;
  const unsubscribe = store.subscribe(() => {
    calls += 1;
  });
  store.applyPatch({ theme: 'dark' });
  assert.equal(calls, 1);
  unsubscribe();
  store.applyPatch({ theme: 'light' });
  assert.equal(calls, 1);
});
