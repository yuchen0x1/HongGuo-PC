// 冲突引擎测试：逐一消费 conformance/sync/*.json 冲突夹具，并覆盖未知实体/入参不可变/剥离字段等边界。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveChange,
  resolveLibraryChange,
  resolveWatchChange,
  resolveProgressChange,
  resolveResumePointerChange,
  resolveSettingsChange,
  resolveDeviceChange,
  resolveDownloadChange,
  stripDownloadFields,
  cloneValue,
  SYNCABLE_SETTING_KEYS,
  DEVICE_LOCAL_SETTING_KEYS,
  DOWNLOAD_FORBIDDEN_FIELDS,
  DOWNLOAD_ALLOWED_FIELDS,
} from '../sync/conflict.mjs';
import { CONFORMANCE_DIR, clone, deepFreeze, loadConformance, verifyConflictCase } from './sync-test-utils.mjs';

const NOW = 1790000000000;
const CONFLICT_FILES = [
  ['library.json', 'library'],
  ['watch.json', 'watch'],
  ['playback-progress.json', 'playbackProgress'],
  ['resume-pointer.json', 'resumePointer'],
  ['settings.json', 'settings'],
  ['device.json', 'device'],
  ['download.json', 'download'],
];

for (const [fileName, entity] of CONFLICT_FILES) {
  test(`夹具 ${fileName}（${entity}）全部用例`, () => {
    const fixture = loadConformance(fileName);
    assert.equal(fixture.entity, entity);
    assert.equal(fixture.conformanceVersion, '1.0');
    assert.equal(fixture.protocolVersion, '1.0');
    assert.equal(fixture.rulesVersion, '1.0');
    assert.ok(Array.isArray(fixture.cases) && fixture.cases.length >= 6, `${fileName} 用例过少`);
    const names = new Set();
    for (const entry of fixture.cases) {
      assert.ok(!names.has(entry.name), `${fileName}: 用例名重复 ${entry.name}`);
      names.add(entry.name);
      assert.equal(entry.entity, entity, `${fileName}::${entry.name}: entity 字段`);
      verifyConflictCase(fileName, entry);
    }
  });
}

test('conformance/sync/manifest.json 列出的夹具文件都存在且被测试覆盖', () => {
  const manifest = loadConformance('manifest.json');
  assert.equal(manifest.conformanceVersion, '1.0');
  const files = manifest.files.map((item) => item.file);
  assert.ok(files.includes('protocol.json'));
  assert.ok(files.includes('client-queue.json'));
  for (const [fileName] of CONFLICT_FILES) assert.ok(files.includes(fileName), `manifest 缺少 ${fileName}`);
  for (const file of files) {
    assert.ok(fs.existsSync(path.join(CONFORMANCE_DIR, file)), `夹具文件缺失：${file}`);
  }
  // 目录中不存在未登记的 json
  const onDisk = fs.readdirSync(CONFORMANCE_DIR).filter((name) => name.endsWith('.json') && name !== 'manifest.json').sort();
  assert.deepEqual(onDisk, files.filter((file) => file !== 'manifest.json').sort());
});

test('resolveChange 分发：未知实体、非法入参、实体不匹配', () => {
  const incoming = {
    protocolVersion: '1.0',
    opId: 'op-x',
    entity: 'bookmark',
    entityId: 'bookmark:s1',
    fields: {},
    baseVersion: 0,
    updatedAt: NOW,
    deviceId: 'dev-a',
    tombstone: false,
  };
  const unknown = resolveChange({ entity: 'bookmark', current: null, incoming, dataVersion: 1, now: NOW });
  assert.equal(unknown.status, 'ignored');
  assert.equal(unknown.reason, 'UNKNOWN_ENTITY');
  assert.equal(unknown.record, null);

  const invalid = resolveChange({ entity: 'library', current: null, incoming: null, dataVersion: 1, now: NOW });
  assert.equal(invalid.status, 'ignored');
  assert.equal(invalid.reason, 'INVALID_CHANGE');

  const current = {
    entity: 'library',
    entityId: 'library:s1',
    fields: { favorite: true },
    dataVersion: 3,
    updatedAt: NOW,
    deviceId: 'dev-a',
    lastOpId: 'op-a',
    tombstone: false,
  };
  const mismatch = resolveChange({
    entity: 'library',
    current,
    incoming: { protocolVersion: '1.0', opId: 'op-y', entity: 'library', entityId: 'library:s2', fields: {}, baseVersion: 3, updatedAt: NOW, deviceId: 'dev-b', tombstone: false },
    dataVersion: 4,
    now: NOW,
  });
  assert.equal(mismatch.status, 'ignored');
  assert.equal(mismatch.reason, 'ENTITY_MISMATCH');
  assert.equal(mismatch.record, current);

  // 每个实体独立解析函数均已导出且可直接调用
  for (const fn of [resolveLibraryChange, resolveWatchChange, resolveProgressChange, resolveResumePointerChange, resolveSettingsChange, resolveDeviceChange, resolveDownloadChange]) {
    assert.equal(typeof fn, 'function');
  }
});

test('resolveChange 不修改入参：深冻结的 applied / ignored 场景均不抛错', () => {
  const baseIncoming = deepFreeze({
    protocolVersion: '1.0',
    opId: 'op-1',
    entity: 'library',
    entityId: 'library:s1',
    fields: { favorite: true, title: '标题', nested: { deep: [1, 2, 3] } },
    baseVersion: 3,
    updatedAt: NOW,
    deviceId: 'dev-b',
    tombstone: false,
  });
  const current = deepFreeze({
    entity: 'library',
    entityId: 'library:s1',
    fields: { favorite: false, followed: true },
    dataVersion: 3,
    updatedAt: NOW - 1000,
    deviceId: 'dev-a',
    lastOpId: 'op-a',
    tombstone: false,
    fieldMeta: {
      favorite: { normalizedUpdatedAt: NOW - 2000, deviceId: 'dev-a', opId: 'op-a' },
      followed: { normalizedUpdatedAt: NOW - 1000, deviceId: 'dev-a', opId: 'op-a' },
    },
  });
  const appended = resolveChange({ entity: 'library', current, incoming: baseIncoming, dataVersion: 4, now: NOW });
  assert.equal(appended.status, 'applied');
  assert.deepEqual(appended.record.fields, { favorite: true, followed: true, title: '标题' });
  // 输入对象未被增删字段
  assert.deepEqual(Object.keys(appended.record.fields).sort(), ['favorite', 'followed', 'title']);

  // ignored 路径同样不接受修改
  const stale = deepFreeze({
    protocolVersion: '1.0',
    opId: 'op-2',
    entity: 'library',
    entityId: 'library:s1',
    fields: { favorite: true },
    baseVersion: 1,
    updatedAt: NOW - 5000,
    deviceId: 'dev-c',
    tombstone: false,
  });
  const ignored = resolveChange({ entity: 'library', current, incoming: stale, dataVersion: 4, now: NOW });
  assert.equal(ignored.status, 'ignored');
  assert.equal(ignored.record, current);
});

test('incoming.updatedAt 由 now 重新规范化（不信任预置的 normalizedUpdatedAt 字段）', () => {
  // 客户端伪造的 future 时间与伪造 normalizedUpdatedAt 均不能绕过规范化
  const current = {
    entity: 'library',
    entityId: 'library:s1',
    fields: { favorite: false },
    dataVersion: 2,
    updatedAt: NOW,
    deviceId: 'dev-a',
    lastOpId: 'op-a',
    tombstone: false,
    fieldMeta: { favorite: { normalizedUpdatedAt: NOW, deviceId: 'dev-a', opId: 'op-a' } },
  };
  const forged = {
    protocolVersion: '1.0',
    opId: 'op-z',
    entity: 'library',
    entityId: 'library:s1',
    fields: { favorite: true },
    baseVersion: 1,
    updatedAt: NOW + 10 * 60 * 1000, // 超过 5 分钟未来窗口 → 钳制到 now
    normalizedUpdatedAt: Number.MAX_SAFE_INTEGER,
    deviceId: 'dev-a',
    tombstone: false,
  };
  const outcome = resolveChange({ entity: 'library', current, incoming: forged, dataVersion: 3, now: NOW });
  // 规范化后 updatedAt=now（与 current 同时间），tie-break: deviceId 相同 dev-a，opId 'op-z' > 'op-a' → incoming 仍胜出
  assert.equal(outcome.status, 'applied');
  assert.equal(outcome.record.updatedAt, NOW);
  assert.equal(outcome.record.dataVersion, 3);

  // 若伪造者的 opId 更小，则规范化到 now 后在同 deviceId 下会输给 current
  const forgedTie = { ...forged, opId: 'op-0', baseVersion: 1 };
  const tieOutcome = resolveChange({ entity: 'library', current, incoming: forgedTie, dataVersion: 3, now: NOW });
  assert.equal(tieOutcome.status, 'ignored');
  assert.equal(tieOutcome.reason, 'STALE_FIELDS');
});

test('stripDownloadFields：剥离敏感/本机字段与未知字段，仅保留白名单', () => {
  const input = deepFreeze({
    seriesId: 's1',
    episodeVid: 'v1',
    vidIndex: 2,
    title: '第2集',
    quality: '720p',
    status: 'downloading',
    progress: 0.5,
    errorCode: '',
    completedByDeviceId: 'dev-a',
    createdAt: 123,
    destination: 'D:/x.mp4',
    path: '/secret',
    url: 'https://signed',
    headers: { a: 'b' },
    bytesLocal: 999,
    localPath: 'C:/tmp',
    cookie: 'x',
    token: 'y',
    futureField: 'z',
  });
  const { fields, stripped } = stripDownloadFields(input);
  assert.deepEqual(fields, {
    seriesId: 's1',
    episodeVid: 'v1',
    vidIndex: 2,
    title: '第2集',
    quality: '720p',
    status: 'downloading',
    progress: 0.5,
    errorCode: '',
    completedByDeviceId: 'dev-a',
    createdAt: 123,
  });
  for (const key of ['destination', 'path', 'url', 'headers', 'bytesLocal', 'localPath', 'cookie', 'token', 'futureField']) {
    assert.ok(stripped.includes(key), `应剥离 ${key}`);
    assert.equal(Object.prototype.hasOwnProperty.call(fields, key), false);
  }
  for (const key of Object.keys(fields)) assert.ok(DOWNLOAD_ALLOWED_FIELDS.includes(key));
  for (const key of DOWNLOAD_FORBIDDEN_FIELDS) assert.equal(Object.prototype.hasOwnProperty.call(fields, key), false);
  // 非法输入
  assert.deepEqual(stripDownloadFields(null), { fields: {}, stripped: ['fields'] });
  assert.deepEqual(stripDownloadFields({ vidIndex: -1, progress: Number.NaN, title: 5 }).fields, {});
  const bad = stripDownloadFields({ vidIndex: -1, progress: Number.NaN, title: 5 });
  assert.deepEqual(bad.stripped.sort(), ['progress', 'title', 'vidIndex']);
  // 结果可 JSON 序列化且不含危险键
  const polluted = stripDownloadFields(JSON.parse('{"seriesId":"s1","__proto__":{"x":1}}'));
  assert.equal(Object.prototype.hasOwnProperty.call(polluted.fields, '__proto__'), false);
  assert.ok(polluted.stripped.includes('__proto__'));
  assert.equal(({}).x, undefined);
});

test('cloneValue：危险键/不可序列化值/深度限制', () => {
  const cloned = cloneValue(JSON.parse('{"a":1,"__proto__":{"polluted":true},"nested":{"b":[1,"x",null,true]},"fn":1}'));
  assert.deepEqual(cloned, { a: 1, nested: { b: [1, 'x', null, true] }, fn: 1 });
  assert.equal(cloned.polluted, undefined);
  assert.equal(({}).polluted, undefined);
  assert.equal(cloneValue(Number.NaN), null);
  assert.equal(cloneValue(Number.POSITIVE_INFINITY), null);
  assert.equal(cloneValue(undefined), null);
  assert.equal(cloneValue(() => 1), null);
  // 深度限制：第 7 层起截断为 null，不抛栈溢出
  let deep = { v: 1 };
  for (let i = 0; i < 20; i += 1) deep = { next: deep };
  const clonedDeep = cloneValue(deep);
  let cursor = clonedDeep;
  let depth = 0;
  while (cursor && typeof cursor === 'object' && cursor.next !== undefined && cursor.next !== null) {
    cursor = cursor.next;
    depth += 1;
  }
  assert.ok(depth <= 7, `深度应被限制，实际 ${depth}`);
});

test('设置白名单与设备本地字段常量与契约一致', () => {
  assert.deepEqual([...SYNCABLE_SETTING_KEYS], [
    'locale',
    'theme',
    'playback.autoNext',
    'playback.defaultQuality',
    'playback.volume',
    'downloads.quality',
    'notifications.enabled',
  ]);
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
});

test('settings：深层嵌套/扁平混用与布尔数值类型严格校验', () => {
  const outcome = resolveSettingsChange({
    current: null,
    incoming: deepFreeze({
      protocolVersion: '1.0',
      opId: 'op-s',
      entity: 'settings',
      entityId: 'settings:user',
      fields: {
        'playback.volume': 0.25,
        playback: { autoNext: 'yes', volume: 0.5 },
        notifications: { enabled: 1 },
        gpuSafeMode: true,
        zoomFactor: 1.25,
      },
      baseVersion: 0,
      updatedAt: NOW,
      deviceId: 'dev-a',
      tombstone: false,
    }),
    dataVersion: 2,
    now: NOW,
  });
  assert.equal(outcome.status, 'applied');
  assert.equal(outcome.reason, 'CREATED');
  // 扁平 'playback.volume' 先出现、嵌套 playback.volume 后出现 → 后者覆盖前者；非法类型与设备本地字段被忽略
  assert.deepEqual(outcome.record.fields, { 'playback.volume': 0.5 });
  assert.deepEqual(outcome.ignoredFields, ['playback.autoNext', 'notifications.enabled', 'gpuSafeMode', 'zoomFactor']);
  assert.equal(outcome.record.dataVersion, 2);
});

test('基线版本 > 0 但记录不存在（墓碑已被 GC 压缩）：所有实体忽略为 STALE_BASE，不复活记录', () => {
  const samples = [
    ['library', 'library:s1', { favorite: true }],
    ['watch', 'watch:s1:v1', { watched: true, generation: 1 }],
    ['playbackProgress', 'series:s1:episode:v1', { generation: 1, positionSec: 10, completed: false }],
    ['resumePointer', 'series:s1:resume', { vid: 'v1', positionSec: 10 }],
    ['settings', 'settings:user', { locale: 'zh-CN' }],
    ['device', 'device:dev-a', { name: '设备 A' }],
    ['download', 'download:dev-a:t1', { seriesId: 's1', status: 'queued' }],
  ];
  for (const [entity, entityId, fields] of samples) {
    const stale = deepFreeze({
      protocolVersion: '1.0',
      opId: `op-stale-${entity}`,
      entity,
      entityId,
      fields: { ...fields },
      baseVersion: 3,
      updatedAt: NOW,
      deviceId: entity === 'device' ? 'dev-a' : 'dev-a',
      tombstone: false,
    });
    const ignored = resolveChange({ entity, current: null, incoming: stale, dataVersion: 5, now: NOW });
    assert.equal(ignored.status, 'ignored', `${entity}: 旧基线离线修改不得复活记录`);
    assert.equal(ignored.reason, 'STALE_BASE', `${entity}: reason`);
    assert.equal(ignored.record, null, `${entity}: record 保持 null`);
    // 墓碑操作同样不因旧基线创建新墓碑
    const staleDelete = deepFreeze({ ...stale, opId: `op-stale-del-${entity}`, tombstone: true, fields: {} });
    const ignoredDelete = resolveChange({ entity, current: null, incoming: staleDelete, dataVersion: 5, now: NOW });
    assert.equal(ignoredDelete.status, 'ignored', `${entity}: 旧基线墓碑忽略`);
    assert.equal(ignoredDelete.reason, 'STALE_BASE', `${entity}: 旧基线墓碑 reason`);
    // 对照：baseVersion === 0 的离线新建仍可在当前不存在记录时创建（除设备/下载等既有约束外）
    if (entity === 'library') {
      const fresh = deepFreeze({ ...stale, opId: 'op-fresh', baseVersion: 0 });
      const created = resolveChange({ entity, current: null, incoming: fresh, dataVersion: 6, now: NOW });
      assert.equal(created.status, 'applied');
      assert.equal(created.reason, 'CREATED');
    }
  }
});
