// 契约常量测试：AppServices 方法/事件清单、端口契约、能力键与同步不可用状态。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SERVICE_DOMAINS,
  SERVICE_EVENT_NAMES,
  SERVICE_EVENTS,
  SERVICE_METHODS,
  SYNC_UNAVAILABLE_REASON,
  serviceEventNames,
  serviceMethodNames,
  syncUnavailableStatus,
} from '../../platform/contracts/services.mjs';
import {
  CAPABILITY_KEYS,
  PORT_CONTRACTS,
  PORT_NAMES,
  capabilityValue,
  hasCapability,
} from '../../platform/contracts/ports.mjs';

test('SERVICE_DOMAINS 与 SERVICE_METHODS：31 个唯一方法、域前缀合法、冻结', () => {
  assert.equal(SERVICE_DOMAINS.length, 11);
  assert.ok(Object.isFrozen(SERVICE_DOMAINS));
  assert.equal(SERVICE_METHODS.length, 31);
  assert.ok(Object.isFrozen(SERVICE_METHODS));
  assert.equal(new Set(SERVICE_METHODS).size, SERVICE_METHODS.length);
  for (const method of SERVICE_METHODS) {
    const [domain, name, extra] = method.split('.');
    assert.ok(SERVICE_DOMAINS.includes(domain), `未知域: ${method}`);
    assert.ok(name && /^[A-Za-z][A-Za-z0-9]*$/.test(name), `方法名非法: ${method}`);
    assert.equal(extra, undefined, `方法名只能是 domain.method: ${method}`);
  }
  for (const domain of SERVICE_DOMAINS) {
    assert.ok(SERVICE_METHODS.some(method => method.startsWith(`${domain}.`)), `域缺少方法: ${domain}`);
  }
});

test('serviceMethodNames / serviceEventNames 返回副本，不暴露可变常量', () => {
  const methods = serviceMethodNames();
  assert.deepEqual(methods, [...SERVICE_METHODS]);
  methods.push('catalog.injected');
  assert.equal(SERVICE_METHODS.includes('catalog.injected'), false);
  const events = serviceEventNames();
  assert.deepEqual(events, [...SERVICE_EVENTS]);
  events.push('fake.event');
  assert.equal(SERVICE_EVENTS.includes('fake.event'), false);
  assert.equal(SERVICE_EVENT_NAMES.DOWNLOADS_PROGRESS, 'downloads.progress');
  assert.deepEqual([...SERVICE_EVENTS], ['downloads.progress']);
  assert.ok(Object.isFrozen(SERVICE_EVENT_NAMES));
});

test('同步状态在 P10 前固定不可用（不伪造成功）', () => {
  assert.equal(SYNC_UNAVAILABLE_REASON, 'P10_NOT_WIRED');
  const status = syncUnavailableStatus();
  assert.deepEqual(status, { available: false, protocol: '1.0', reason: 'P10_NOT_WIRED' });
  const second = syncUnavailableStatus();
  assert.notEqual(status, second);
});

test('PORT_NAMES / PORT_CONTRACTS：12 个端口、方法清单完整且冻结', () => {
  const names = Object.values(PORT_NAMES);
  assert.equal(names.length, 12);
  assert.ok(Object.isFrozen(PORT_NAMES));
  assert.deepEqual(Object.keys(PORT_CONTRACTS).sort(), [...names].sort());
  assert.ok(Object.isFrozen(PORT_CONTRACTS));
  for (const key of names) {
    const contract = PORT_CONTRACTS[key];
    assert.ok(Object.isFrozen(contract), `${key} 未冻结`);
    assert.equal(contract.name, key);
    assert.equal(typeof contract.responsibility, 'string');
    assert.ok(contract.responsibility.length > 5);
    assert.ok(Object.isFrozen(contract.required));
    assert.ok(contract.required.length > 0);
    assert.equal(new Set(contract.required).size, contract.required.length, `${key} 方法重复`);
    for (const method of contract.required) assert.equal(typeof method, 'string');
    assert.equal(typeof contract.notes, 'string');
    assert.ok(contract.notes.length > 5);
  }
  // 关键端口的方法与架构文档 §2.4 职责一致
  assert.deepEqual([...PORT_CONTRACTS.SecureStorePort.required], ['isAvailable', 'get', 'set', 'remove']);
  assert.ok(PORT_CONTRACTS.FileSystemPort.required.includes('openFolder'));
  assert.ok(PORT_CONTRACTS.BackgroundTaskPort.required.includes('onProgress'));
  assert.ok(PORT_CONTRACTS.UpdaterPort.required.includes('install'));
  assert.ok(PORT_CONTRACTS.SystemMediaControlsPort.required.includes('setNowPlaying'));
  assert.ok(PORT_CONTRACTS.CastingPort.required.includes('discover'));
});

test('CAPABILITY_KEYS 与 capabilityValue / hasCapability 只读安全查找', () => {
  assert.ok(Object.isFrozen(CAPABILITY_KEYS));
  const values = Object.values(CAPABILITY_KEYS);
  assert.equal(new Set(values).size, values.length);
  assert.equal(CAPABILITY_KEYS.DOWNLOADS_BACKGROUND, 'downloads.background');
  assert.equal(CAPABILITY_KEYS.PLAYBACK_COMPAT_TRANSCODE, 'playback.compatTranscode');
  assert.equal(CAPABILITY_KEYS.SYSTEM_MEDIA_CONTROLS, 'systemMediaControls');
  assert.equal(CAPABILITY_KEYS.SYNC, 'sync');

  const caps = { downloads: { background: true, progressEvents: false }, playback: { compatTranscode: true }, sync: { available: false } };
  assert.equal(capabilityValue(caps, 'downloads.background'), true);
  assert.equal(capabilityValue(caps, 'downloads.progressEvents'), false);
  assert.equal(capabilityValue(caps, 'playback.compatTranscode'), true);
  assert.equal(capabilityValue(caps, 'downloads.missing'), undefined);
  assert.equal(capabilityValue(caps, 'missing.deep'), undefined);
  assert.equal(capabilityValue(null, 'downloads.background'), undefined);
  assert.equal(capabilityValue(undefined, 'downloads.background'), undefined);
  assert.equal(capabilityValue('text', 'downloads.background'), undefined);
  assert.equal(capabilityValue(caps, ''), undefined);
  assert.equal(capabilityValue(caps, null), undefined);
  // 原型链属性不应被当作能力
  assert.equal(capabilityValue(caps, 'constructor'), undefined);
  assert.equal(capabilityValue(caps, 'downloads.constructor'), undefined);

  assert.equal(hasCapability(caps, 'downloads.background'), true);
  assert.equal(hasCapability(caps, 'downloads.progressEvents'), false);
  assert.equal(hasCapability(caps, 'sync'), false, '对象形态的能力值不按 true 处理');
  assert.equal(hasCapability({ sync: true }, 'sync'), true);
  assert.equal(hasCapability(null, 'sync'), false);
});
