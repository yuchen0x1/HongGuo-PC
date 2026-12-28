// 共享核心测试：设置默认值、白名单、校验、补丁、同步投影与迁移（src/core/settings.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  applySettingsPatch,
  DEFAULT_SETTINGS,
  DEVICE_LOCAL_SETTING_KEYS,
  flattenSyncableSettings,
  migrateSettings,
  normalizeLocale,
  normalizeQuality,
  normalizeTheme,
  pickSyncableSettings,
  SETTINGS_SCHEMA_VERSION,
  SYNCABLE_SETTING_KEYS,
  validateSettingsPatch,
} from '../settings.mjs';

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

test('DEFAULT_SETTINGS 为冻结的规范默认值', () => {
  assert.equal(SETTINGS_SCHEMA_VERSION, 1);
  assert.equal(Object.isFrozen(DEFAULT_SETTINGS), true);
  assert.equal(Object.isFrozen(DEFAULT_SETTINGS.playback), true);
  assert.equal(Object.isFrozen(DEFAULT_SETTINGS.downloads), true);
  assert.equal(Object.isFrozen(DEFAULT_SETTINGS.notifications), true);
  assert.deepEqual(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), {
    schemaVersion: 1,
    locale: 'zh-CN',
    theme: 'system',
    playback: { autoNext: true, defaultQuality: 'auto', volume: 1 },
    downloads: { quality: 'auto' },
    notifications: { enabled: true },
  });
});

test('SYNCABLE_SETTING_KEYS 与 DEVICE_LOCAL_SETTING_KEYS 白名单', () => {
  assert.deepEqual([...SYNCABLE_SETTING_KEYS], [
    'locale',
    'theme',
    'playback.autoNext',
    'playback.defaultQuality',
    'playback.volume',
    'downloads.quality',
    'notifications.enabled',
  ]);
  assert.equal(Object.isFrozen(SYNCABLE_SETTING_KEYS), true);
  assert.deepEqual([...DEVICE_LOCAL_SETTING_KEYS], [
    'proxy',
    'downloadDirectory',
    'windowBounds',
    'closeToTray',
    'gpuSafeMode',
    'zoomFactor',
    'trayEnabled',
    'deviceLocal',
  ]);
  for (const key of DEVICE_LOCAL_SETTING_KEYS) assert.equal(SYNCABLE_SETTING_KEYS.includes(key), false);
});

test('归一化辅助：locale / theme / quality', () => {
  assert.equal(normalizeLocale('zh-cn'), 'zh-CN');
  assert.equal(normalizeLocale('EN_us'), 'en-US');
  assert.equal(normalizeLocale('zh-hans-cn'), 'zh-Hans-CN');
  assert.equal(normalizeLocale('x'), null);
  assert.equal(normalizeLocale('zh--CN'), null);
  assert.equal(normalizeLocale(123), null);
  assert.equal(normalizeTheme('DARK'), 'dark');
  assert.equal(normalizeTheme('blue'), null);
  assert.equal(normalizeQuality('720P'), '720p');
  assert.equal(normalizeQuality('4k'), null);
});

test('validateSettingsPatch：合法/非法/忽略未知与设备本地字段', () => {
  assert.deepEqual(validateSettingsPatch({ theme: 'dark', playback: { volume: 0.5, autoNext: false }, downloads: { quality: '1080p' }, notifications: { enabled: false }, locale: 'en-US' }), { valid: true, errors: [] });
  assert.deepEqual(validateSettingsPatch({ 'playback.volume': 0.2 }), { valid: true, errors: [] });
  assert.equal(validateSettingsPatch({ proxy: 'http://127.0.0.1:7890', windowBounds: { x: 1 }, somethingNew: 1 }).valid, true);
  assert.equal(validateSettingsPatch(null).valid, false);
  assert.equal(validateSettingsPatch([]).valid, false);
  const bad = validateSettingsPatch({ theme: 'neon', playback: { volume: 2, autoNext: 'yes', defaultQuality: '4k' }, downloads: { quality: 7 }, locale: '??', notifications: { enabled: 1 } });
  assert.equal(bad.valid, false);
  assert.equal(bad.errors.length, 7);
  assert.ok(bad.errors.some(error => error.startsWith('theme')));
  assert.ok(bad.errors.some(error => error.startsWith('playback.volume')));
  assert.ok(bad.errors.some(error => error.startsWith('playback.autoNext')));
  const wrongContainer = validateSettingsPatch({ playback: 'fast' });
  assert.equal(wrongContainer.valid, false);
  assert.ok(wrongContainer.errors.some(error => error === 'playback: must be an object'));
});

test('applySettingsPatch：嵌套与点分写法、只应用白名单合法字段、不修改入参', () => {
  const current = deepFreeze(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)));
  const patch = deepFreeze({
    theme: 'dark',
    locale: 'en-us',
    playback: { autoNext: false, volume: 0.33333, defaultQuality: '1080p' },
    'downloads.quality': '720p',
    notifications: { enabled: false },
  });
  const next = applySettingsPatch(current, patch, { now: 1700000000000 });
  assert.deepEqual(next, {
    schemaVersion: 1,
    locale: 'en-US',
    theme: 'dark',
    playback: { autoNext: false, defaultQuality: '1080p', volume: 0.333 },
    downloads: { quality: '720p' },
    notifications: { enabled: false },
  });
  assert.notEqual(next, current);
  assert.notEqual(next.playback, current.playback);
  assert.equal(current.theme, 'system');
  assert.equal(next.metadata, undefined);
});

test('applySettingsPatch：未知字段、设备本地字段、非法值被忽略；非法 patch 返回规范化副本', () => {
  const current = deepFreeze({ ...JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), theme: 'dark' });
  const next = applySettingsPatch(current, {
    proxy: 'http://user:pass@127.0.0.1:7890',
    downloadDirectory: 'D:/downloads',
    windowBounds: { width: 1200, height: 800 },
    closeToTray: true,
    gpuSafeMode: true,
    zoomFactor: 1.25,
    trayEnabled: true,
    deviceLocal: { anything: true },
    futureFeature: { enabled: true },
    theme: 'neon',
    playback: { volume: 5, autoNext: 'off', future: 1 },
    downloads: { quality: '8k' },
  });
  assert.equal(next.theme, 'dark');
  assert.deepEqual(next.playback, { autoNext: true, defaultQuality: 'auto', volume: 1 });
  assert.deepEqual(next.downloads, { quality: 'auto' });
  for (const key of [...DEVICE_LOCAL_SETTING_KEYS, 'futureFeature']) assert.equal(key in next, false);
  const unchanged = applySettingsPatch(current, 'not-an-object');
  assert.deepEqual(unchanged, current);
  assert.notEqual(unchanged, current);
  const dottedWins = applySettingsPatch(current, { 'playback.volume': 0.5 });
  assert.equal(dottedWins.playback.volume, 0.5);
  // 嵌套对象优先于点分键
  const nestedWins = applySettingsPatch(current, { playback: { volume: 0.25 }, 'playback.volume': 0.75 });
  assert.equal(nestedWins.playback.volume, 0.25);
});

test('pickSyncableSettings：仅包含白名单字段且排除设备本地/metadata', () => {
  const source = deepFreeze({
    schemaVersion: 1,
    locale: 'en-US',
    theme: 'dark',
    playback: { autoNext: false, defaultQuality: '720p', volume: 0.5 },
    downloads: { quality: '1080p' },
    notifications: { enabled: false },
    proxy: 'http://127.0.0.1:7890',
    downloadDirectory: '/downloads',
    windowBounds: { x: 10 },
    closeToTray: true,
    gpuSafeMode: true,
    zoomFactor: 1.2,
    trayEnabled: false,
    deviceLocal: { a: 1 },
    metadata: { note: 'keep out' },
    unknown: 1,
  });
  const syncable = pickSyncableSettings(source);
  assert.deepEqual(syncable, {
    locale: 'en-US',
    theme: 'dark',
    playback: { autoNext: false, defaultQuality: '720p', volume: 0.5 },
    downloads: { quality: '1080p' },
    notifications: { enabled: false },
  });
  assert.notEqual(syncable.playback, source.playback);
  for (const key of [...DEVICE_LOCAL_SETTING_KEYS, 'metadata', 'unknown']) assert.equal(key in syncable, false);
});

test('flattenSyncableSettings：点分键与原始值', () => {
  const flat = flattenSyncableSettings({ theme: 'light', playback: { volume: 0.4 } });
  assert.deepEqual(flat, {
    locale: 'zh-CN',
    theme: 'light',
    'playback.autoNext': true,
    'playback.defaultQuality': 'auto',
    'playback.volume': 0.4,
    'downloads.quality': 'auto',
    'notifications.enabled': true,
  });
  assert.deepEqual(Object.keys(flat), [...SYNCABLE_SETTING_KEYS]);
});

test('migrateSettings：v0 旧扁平字段迁移与默认回退', () => {
  const migrated = migrateSettings({
    theme: 'dark',
    locale: 'zh-cn',
    autoNext: false,
    defaultQuality: '720P',
    volume: 0.5,
    downloadQuality: '1080p',
    notifications: false,
    proxy: 'http://127.0.0.1:7890',
  });
  assert.deepEqual(migrated, {
    schemaVersion: 1,
    locale: 'zh-CN',
    theme: 'dark',
    playback: { autoNext: false, defaultQuality: '720p', volume: 0.5 },
    downloads: { quality: '1080p' },
    notifications: { enabled: false },
  });
  assert.equal('proxy' in migrated, false);
  const nestedPreferred = migrateSettings({ autoNext: false, playback: { autoNext: true } });
  assert.equal(nestedPreferred.playback.autoNext, true);
  assert.deepEqual(migrateSettings(undefined), DEFAULT_SETTINGS);
  assert.deepEqual(migrateSettings('garbage'), DEFAULT_SETTINGS);
  assert.deepEqual(migrateSettings({ theme: 'neon', playback: { volume: 99 }, downloads: 'x' }), DEFAULT_SETTINGS);
});

test('migrateSettings：版本号处理、metadata 深拷贝、幂等且不修改入参', () => {
  const raw = deepFreeze({ schemaVersion: 1, theme: 'light', metadata: { importedFrom: '6.55', nested: { a: [1, 2] } } });
  const once = migrateSettings(raw);
  assert.equal(once.schemaVersion, 1);
  assert.equal(once.theme, 'light');
  assert.deepEqual(once.metadata, { importedFrom: '6.55', nested: { a: [1, 2] } });
  assert.notEqual(once.metadata, raw.metadata);
  assert.notEqual(once.metadata.nested, raw.metadata.nested);
  const twice = migrateSettings(once);
  assert.deepEqual(twice, once);
  assert.notEqual(twice.metadata, once.metadata);
  // v1 不再读取 v0 扁平别名
  const strictV1 = migrateSettings({ schemaVersion: 1, autoNext: false, theme: 'dark' });
  assert.equal(strictV1.playback.autoNext, true);
  assert.equal(strictV1.theme, 'dark');
  // 高于当前版本按当前版本读取已知字段
  const future = migrateSettings({ schemaVersion: 9, schema_version: 9, theme: 'dark' });
  assert.equal(future.schemaVersion, 1);
  assert.equal(future.theme, 'dark');
});

test('migrateSettings：循环引用 metadata 不抛异常且被安全裁剪', () => {
  const metadata = { name: 'ok' };
  metadata.self = metadata;
  metadata.bad = () => {};
  const migrated = migrateSettings({ metadata });
  assert.equal(migrated.metadata.name, 'ok');
  assert.equal('self' in migrated.metadata, false);
  assert.equal('bad' in migrated.metadata, false);
  assert.doesNotThrow(() => migrateSettings({ metadata: { get boom() { throw new Error('should not read'); } } }));
});

test('applySettingsPatch 与 migrateSettings 组合时保持幂等', () => {
  const first = applySettingsPatch(DEFAULT_SETTINGS, { theme: 'dark', playback: { volume: 0.8 } });
  const second = applySettingsPatch(first, {});
  assert.deepEqual(second, first);
  assert.deepEqual(migrateSettings(first), first);
});
