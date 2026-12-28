// 共享核心测试：平台能力声明与查询（src/core/capabilities.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CAPABILITY_DOMAINS,
  CAPABILITY_KEYS,
  createCapabilities,
  DEFAULT_CAPABILITIES,
  getCapability,
  hasCapability,
  listEnabledCapabilities,
  requireCapability,
  withCapability,
} from '../capabilities.mjs';
import { ERROR_CODES } from '../result.mjs';

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) freeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

test('DEFAULT_CAPABILITIES：所有已知能力默认 false 且深度冻结', () => {
  assert.equal(Object.isFrozen(DEFAULT_CAPABILITIES), true);
  for (const domain of Object.keys(CAPABILITY_DOMAINS)) {
    assert.equal(Object.isFrozen(DEFAULT_CAPABILITIES[domain]), true);
    for (const key of CAPABILITY_DOMAINS[domain]) assert.equal(DEFAULT_CAPABILITIES[domain][key], false);
  }
  assert.equal(hasCapability(DEFAULT_CAPABILITIES, 'downloads.background'), false);
  assert.equal(hasCapability(DEFAULT_CAPABILITIES, 'sync.available'), false);
  for (const path of CAPABILITY_KEYS) assert.equal(hasCapability(DEFAULT_CAPABILITIES, path), false, path);
  const expected = [
    'downloads.background',
    'downloads.serverQueue',
    'playback.compatTranscode',
    'playback.systemMediaControls',
    'playback.casting',
    'playback.pictureInPicture',
    'storage.secure',
    'storage.localFiles',
    'sync.available',
    'notifications.local',
    'update.inApp',
    'account.official',
  ];
  for (const path of expected) assert.equal(CAPABILITY_KEYS.includes(path), true, path);
});

test('createCapabilities：默认全 false、不共享默认对象、嵌套/扁平/别名覆盖', () => {
  const empty = createCapabilities();
  assert.deepEqual(empty, DEFAULT_CAPABILITIES);
  assert.notEqual(empty, DEFAULT_CAPABILITIES);
  assert.notEqual(empty.downloads, DEFAULT_CAPABILITIES.downloads);
  assert.equal(createCapabilities(null).sync.available, false);
  assert.equal(createCapabilities('x').sync.available, false);

  const overrides = freeze({
    downloads: { background: true, serverQueue: true, pauseResume: 1 },
    playback: { compatTranscode: true, pictureInPicture: true },
    storage: { secure: true, localFiles: true },
    sync: { available: true },
    notifications: { local: true },
    'storage.localFiles': true,
  });
  const caps = createCapabilities(overrides);
  assert.equal(caps.downloads.background, true);
  assert.equal(caps.downloads.serverQueue, true);
  assert.equal(caps.downloads.pauseResume, true);
  assert.equal(caps.playback.compatTranscode, true);
  assert.equal(caps.playback.pictureInPicture, true);
  assert.equal(caps.playback.casting, false);
  assert.equal(caps.playback.systemMediaControls, false);
  assert.equal(caps.storage.secure, true);
  assert.equal(caps.storage.localFiles, true);
  assert.equal(caps.sync.available, true);
  assert.equal(caps.notifications.local, true);
  assert.equal(caps.notifications.push, false);
  assert.equal(caps.update.inApp, false);
  assert.equal(overrides.downloads.background, true);
  assert.equal(DEFAULT_CAPABILITIES.downloads.background, false);
});

test('createCapabilities：顶层别名、未知字段浅合并保留', () => {
  const caps = createCapabilities({
    systemMediaControls: true,
    'playback.casting': true,
    customDomain: { nested: { a: 1 }, flag: true },
    experimentalFlag: true,
    downloads: { futureCapability: 'beta' },
  });
  assert.equal(caps.playback.systemMediaControls, true);
  assert.equal(caps.playback.casting, true);
  assert.deepEqual(caps.customDomain, { nested: { a: 1 }, flag: true });
  assert.equal(caps.experimentalFlag, true);
  assert.equal(caps.downloads.futureCapability, 'beta');
  assert.equal(caps.downloads.background, false);
  assert.equal(hasCapability(caps, 'downloads.futureCapability'), false);
  // 覆盖数值为布尔能力时按 truthy 布尔化
  assert.equal(createCapabilities({ sync: { available: 0 } }).sync.available, false);
  assert.equal(createCapabilities({ sync: { available: 'true' } }).sync.available, true);
});

test('hasCapability / getCapability：仅明确 true 才可用，支持数组路径与缺失路径', () => {
  const caps = createCapabilities({ downloads: { background: true }, playback: { casting: true } });
  assert.equal(hasCapability(caps, 'downloads.background'), true);
  assert.equal(hasCapability(caps, ['downloads', 'background']), true);
  assert.equal(hasCapability(caps, 'downloads.serverQueue'), false);
  assert.equal(hasCapability(caps, 'downloads.missing'), false);
  assert.equal(hasCapability(caps, 'missing.domain'), false);
  assert.equal(hasCapability(caps, ''), false);
  assert.equal(hasCapability(caps, null), false);
  assert.equal(hasCapability(null, 'downloads.background'), false);
  assert.equal(hasCapability({ downloads: { background: 'yes' } }, 'downloads.background'), false);
  assert.equal(getCapability(caps, 'downloads.background'), true);
  assert.equal(getCapability(caps, 'downloads.serverQueue'), false);
  assert.equal(getCapability(caps, 'nope'), false);
  assert.equal(getCapability(caps, ['playback', 'casting']), true);
  assert.equal(hasCapability(caps, '__proto__.toString'), false);
  assert.equal(getCapability(caps, 'constructor'), false);
});

test('requireCapability：可用返回 ok(true)，不可用返回 CAPABILITY_UNAVAILABLE 失败信封', () => {
  const caps = createCapabilities({ downloads: { background: true } });
  const okResult = requireCapability(caps, 'downloads.background');
  assert.deepEqual(okResult, { ok: true, data: true });
  const failure = requireCapability(caps, 'playback.compatTranscode');
  assert.equal(failure.ok, false);
  assert.equal(failure.error.code, ERROR_CODES.CAPABILITY_UNAVAILABLE);
  assert.equal(failure.error.retryable, false);
  assert.deepEqual(failure.error.details, { capability: 'playback.compatTranscode' });
  assert.equal(failure.error.message.includes('playback.compatTranscode'), true);
  const custom = requireCapability(caps, ['playback', 'casting'], '当前设备不支持投屏');
  assert.equal(custom.ok, false);
  assert.equal(custom.error.message, '当前设备不支持投屏');
  assert.deepEqual(custom.error.details, { capability: 'playback.casting' });
});

test('withCapability / listEnabledCapabilities：不可变更新与启用列表', () => {
  const base = freeze(createCapabilities({ downloads: { background: true } }));
  const next = withCapability(base, 'playback.compatTranscode', true);
  assert.equal(hasCapability(next, 'playback.compatTranscode'), true);
  assert.equal(hasCapability(next, 'downloads.background'), true);
  assert.equal(hasCapability(base, 'playback.compatTranscode'), false);
  assert.notEqual(next, base);
  const off = withCapability(next, 'downloads.background', false);
  assert.equal(hasCapability(off, 'downloads.background'), false);
  assert.equal(hasCapability(next, 'downloads.background'), true);
  assert.equal(hasCapability(base, 'downloads.background'), true);
  assert.deepEqual(listEnabledCapabilities(base), ['downloads.background']);
  const many = createCapabilities({ 'storage.secure': true, 'sync.available': true, 'notifications.local': true });
  assert.deepEqual(listEnabledCapabilities(many), ['storage.secure', 'sync.available', 'notifications.local']);
  assert.deepEqual(listEnabledCapabilities(null), []);
});
