// 同步测试共享辅助（非测试文件：文件名不匹配 *.test.mjs，不会被 node --test 收集）。
// 只供 src/core/__tests__/sync-*.test.mjs 使用；服务端测试有各自的小型 helpers。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveChange } from '../sync/conflict.mjs';
import { validateChange } from '../sync/protocol.mjs';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const CONFORMANCE_DIR = path.join(ROOT_DIR, 'conformance', 'sync');
export const TEMP_ROOT = path.join(ROOT_DIR, '.local', 'analysis', 'platform-sync-check');

export function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

export function loadConformance(fileName) {
  return JSON.parse(fs.readFileSync(path.join(CONFORMANCE_DIR, fileName), 'utf8'));
}

export function sortedStrings(list) {
  return [...(list || [])].sort();
}

export function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

// 校验单条 conflict 夹具：输入不可变、状态/理由/字段/墓碑/fieldMeta/ignoredFields 与预期一致。
export function verifyConflictCase(fileName, entry) {
  const label = `${fileName} :: ${entry.name}`;
  const incoming = entry.incoming;
  const currentOriginal = entry.current === null ? null : entry.current;
  const incomingSnapshot = clone(incoming);
  const currentSnapshot = clone(currentOriginal);

  const validity = validateChange(incoming);
  assert.equal(validity.valid, true, `${label}: 夹具 incoming 未通过 validateChange: ${validity.errors.join(',')}`);

  // 深冻结输入：若实现修改入参会在这里抛 TypeError。
  const frozenIncoming = deepFreeze(clone(incoming));
  const frozenCurrent = currentOriginal === null ? null : deepFreeze(clone(currentOriginal));
  const outcome = resolveChange({
    entity: entry.entity,
    current: frozenCurrent,
    incoming: frozenIncoming,
    dataVersion: entry.dataVersion,
    now: entry.now,
  });

  assert.deepEqual(incoming, incomingSnapshot, `${label}: incoming 被修改`);
  assert.deepEqual(currentOriginal, currentSnapshot, `${label}: current 被修改`);

  const expected = entry.expected;
  assert.equal(outcome.status, expected.status, `${label}: status 应为 ${expected.status}，实际 ${outcome.status} (${outcome.reason})`);
  if (expected.reason !== undefined) assert.equal(outcome.reason, expected.reason, `${label}: reason`);

  if (expected.status === 'ignored') {
    assert.equal(outcome.record, frozenCurrent, `${label}: ignored 时 record 必须保持 current 原引用`);
  } else {
    assert.ok(outcome.record && typeof outcome.record === 'object', `${label}: applied 必须返回新 record`);
    assert.notEqual(outcome.record, frozenCurrent, `${label}: applied 必须返回新的 record 对象`);
    assert.equal(outcome.record.dataVersion, entry.dataVersion, `${label}: applied 必须采用并入参 dataVersion`);
  }

  if (expected.unchanged === true) {
    assert.deepEqual(outcome.record, currentOriginal, `${label}: 记录应保持不变`);
  }
  if (expected.recordNull === true) assert.equal(outcome.record, null, `${label}: record 应为 null`);

  const record = outcome.record;
  if (record) {
    if (expected.tombstone !== undefined) assert.equal(record.tombstone, expected.tombstone, `${label}: tombstone`);
    if (expected.dataVersion !== undefined) assert.equal(record.dataVersion, expected.dataVersion, `${label}: record.dataVersion`);
    if (expected.recordFields !== undefined) assert.deepEqual(record.fields, expected.recordFields, `${label}: record.fields`);
    if (expected.fieldMeta !== undefined) assert.deepEqual(record.fieldMeta, expected.fieldMeta, `${label}: record.fieldMeta`);
    if (Object.prototype.hasOwnProperty.call(expected, 'deletedAt')) {
      if (expected.deletedAt === null) {
        assert.equal(Object.prototype.hasOwnProperty.call(record, 'deletedAt'), false, `${label}: 记录不应含 deletedAt`);
      } else {
        assert.equal(record.deletedAt, expected.deletedAt, `${label}: deletedAt`);
      }
    }
    if (expected.changedFields !== undefined) assert.deepEqual(outcome.changedFields, expected.changedFields, `${label}: changedFields`);
  }
  if (expected.ignoredFields !== undefined) {
    assert.deepEqual(sortedStrings(outcome.ignoredFields), sortedStrings(expected.ignoredFields), `${label}: ignoredFields`);
  }
}

export function makeTempDir(name) {
  fs.mkdirSync(TEMP_ROOT, { recursive: true });
  return fs.mkdtempSync(path.join(TEMP_ROOT, `${name}-`));
}

export function removeTempDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // 临时目录清理失败不影响断言结果（目录位于 .local/analysis 下，规模很小）。
  }
}

// 内存存储：同步/异步接口兼容；内部以 JSON 字符串保存以贴近真实持久化。
export function makeMemoryStorage() {
  const map = new Map();
  return {
    map,
    async get(key) {
      return map.has(key) ? JSON.parse(map.get(key)) : undefined;
    },
    async set(key, value) {
      map.set(key, JSON.stringify(value));
    },
    peek(key) {
      return map.has(key) ? JSON.parse(map.get(key)) : undefined;
    },
  };
}
