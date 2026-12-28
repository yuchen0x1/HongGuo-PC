// 协议基础测试：版本协商、变更校验、时间规范化、总排序、实体 ID（含 conformance/sync/protocol.json 夹具）。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as protocol from '../sync/protocol.mjs';
import { loadConformance } from './sync-test-utils.mjs';

const {
  SYNC_PROTOCOL_VERSION,
  SYNC_PROTOCOL_RULES_VERSION,
  DEFAULT_SERVER_PROTOCOL,
  SYNC_ENTITIES,
  MAX_FUTURE_SKEW_MS,
  negotiateProtocol,
  parseProtocolVersion,
  validateChange,
  normalizeUpdatedAt,
  compareOps,
  libraryEntityId,
  progressEntityId,
  resumePointerEntityId,
  watchEntityId,
  settingsEntityId,
  deviceEntityId,
  downloadEntityId,
  parseEntityId,
  entityIdMatchesEntity,
} = protocol;

function validChange(overrides = {}) {
  return {
    protocolVersion: '1.0',
    opId: 'op-1',
    entity: 'library',
    entityId: 'library:s1',
    fields: { favorite: true },
    baseVersion: 0,
    updatedAt: 1790000000000,
    deviceId: 'dev-a',
    tombstone: false,
    ...overrides,
  };
}

test('协议常量与实体列表', () => {
  assert.equal(SYNC_PROTOCOL_VERSION, '1.0');
  assert.equal(SYNC_PROTOCOL_RULES_VERSION, '1.0');
  assert.deepEqual(DEFAULT_SERVER_PROTOCOL, { minMajor: 1, maxMajor: 1, version: '1.0' });
  assert.deepEqual([...SYNC_ENTITIES], ['library', 'playbackProgress', 'resumePointer', 'watch', 'settings', 'device', 'download']);
  assert.ok(Object.isFrozen(SYNC_ENTITIES));
  assert.ok(Object.isFrozen(DEFAULT_SERVER_PROTOCOL));
  assert.equal(MAX_FUTURE_SKEW_MS, 5 * 60 * 1000);
});

test('parseProtocolVersion 只接受 <major>.<minor>', () => {
  assert.deepEqual(parseProtocolVersion('1.0'), { major: 1, minor: 0 });
  assert.deepEqual(parseProtocolVersion(' 12.34 '), { major: 12, minor: 34 });
  assert.equal(parseProtocolVersion('1'), null);
  assert.equal(parseProtocolVersion('1.0.0'), null);
  assert.equal(parseProtocolVersion('v1.0'), null);
  assert.equal(parseProtocolVersion(''), null);
  assert.equal(parseProtocolVersion(null), null);
  assert.equal(parseProtocolVersion(1), null);
});

test('夹具 protocol.json :: negotiation（N/N-1 主版本区间 + 次版本只做加法）', () => {
  const fixture = loadConformance('protocol.json');
  assert.equal(fixture.conformanceVersion, '1.0');
  assert.equal(fixture.protocolVersion, '1.0');
  assert.equal(fixture.rulesVersion, '1.0');
  assert.ok(fixture.negotiation.length >= 8);
  for (const entry of fixture.negotiation) {
    const actual = negotiateProtocol(entry.client, entry.server);
    if (entry.expected.compatible) {
      assert.equal(actual.compatible, true, `${entry.name}: 应兼容`);
      assert.equal(actual.major, entry.expected.major, `${entry.name}: major`);
      assert.equal(actual.version, entry.expected.version, `${entry.name}: version`);
      assert.equal(actual.minor, entry.expected.minor, `${entry.name}: minor`);
      assert.equal(actual.downgraded, entry.expected.downgraded, `${entry.name}: downgraded`);
    } else {
      assert.equal(actual.compatible, false, `${entry.name}: 应不兼容`);
      assert.equal(actual.code, entry.expected.code, `${entry.name}: code`);
      assert.equal(typeof actual.message, 'string');
      assert.ok(actual.message.length > 0, `${entry.name}: message 非空`);
    }
  }
});

test('negotiateProtocol 边界：缺失/非对象参数、对称性、客户端次版本回退', () => {
  for (const bad of [null, undefined, {}, { minMajor: 1, maxMajor: 1 }, { minMajor: 1, maxMajor: 1, version: 'x' }]) {
    const outcome = negotiateProtocol(bad, DEFAULT_SERVER_PROTOCOL);
    assert.equal(outcome.compatible, false);
    assert.equal(outcome.code, 'PROTOCOL_INCOMPATIBLE');
  }
  // 同版本必兼容且不回退
  const same = negotiateProtocol(DEFAULT_SERVER_PROTOCOL, DEFAULT_SERVER_PROTOCOL);
  assert.deepEqual(same, { compatible: true, major: 1, version: '1.0', minor: 0, downgraded: false });
  // 客户端 1.5 对服务端 1.0：可忽略加法 → 协商到 1.0 且标记 downgraded
  const ahead = negotiateProtocol({ minMajor: 1, maxMajor: 1, version: '1.5' }, DEFAULT_SERVER_PROTOCOL);
  assert.equal(ahead.compatible, true);
  assert.equal(ahead.version, '1.0');
  assert.equal(ahead.downgraded, true);
  // 服务端 1.5 对客户端 1.0：客户端按可忽略新增字段处理，不回退
  const serverAhead = negotiateProtocol(DEFAULT_SERVER_PROTOCOL, { minMajor: 1, maxMajor: 1, version: '1.5' });
  assert.equal(serverAhead.compatible, true);
  assert.equal(serverAhead.version, '1.0');
  assert.equal(serverAhead.downgraded, false);
});

test('夹具 protocol.json :: normalizeUpdatedAt', () => {
  const fixture = loadConformance('protocol.json');
  assert.ok(fixture.normalizeUpdatedAt.length >= 6);
  for (const entry of fixture.normalizeUpdatedAt) {
    const options = { now: entry.now };
    if (Object.prototype.hasOwnProperty.call(entry, 'maxFutureSkewMs')) options.maxFutureSkewMs = entry.maxFutureSkewMs;
    assert.equal(normalizeUpdatedAt(entry.updatedAt, options), entry.expected, entry.name);
  }
});

test('normalizeUpdatedAt 默认参数与异常输入', () => {
  const now = 1790000000000;
  assert.equal(normalizeUpdatedAt(now + MAX_FUTURE_SKEW_MS + 1, { now }), now);
  assert.equal(normalizeUpdatedAt(now + MAX_FUTURE_SKEW_MS, { now }), now + MAX_FUTURE_SKEW_MS);
  assert.equal(normalizeUpdatedAt(Number.NaN, { now }), 0);
  assert.equal(normalizeUpdatedAt(Number.POSITIVE_INFINITY, { now }), 0);
  assert.equal(normalizeUpdatedAt(undefined, { now }), 0);
  // now 非有限 → 按 0 处理（窗口 [-∞, 0+skew]，超过 300000 的正时间被钳制到 0）
  assert.equal(normalizeUpdatedAt(400000, {}), 0);
  assert.equal(normalizeUpdatedAt(123, { now: 'abc' }), 123);
  // 负的 maxFutureSkewMs 回退默认 5 分钟
  assert.equal(normalizeUpdatedAt(now + 1000, { now, maxFutureSkewMs: -1 }), now + 1000);
});

test('夹具 protocol.json :: compareOps（字典序升序，较大者胜）', () => {
  const fixture = loadConformance('protocol.json');
  assert.ok(fixture.compareOps.length >= 5);
  for (const entry of fixture.compareOps) {
    assert.equal(compareOps(entry.a, entry.b), entry.expected, `${entry.name}: compareOps(a,b)`);
    assert.equal(compareOps(entry.b, entry.a), entry.expected === 0 ? 0 : -entry.expected, `${entry.name}: 反对称性`);
  }
});

test('compareOps 字符串比较按 UTF-16 码元，不使用 locale', () => {
  const base = { normalizedUpdatedAt: 1 };
  // 'Z' (0x5A) < 'a' (0x61)：localeCompare 可能给出不同结果，这里必须是码元顺序
  assert.equal(compareOps({ ...base, deviceId: 'Z', opId: '1' }, { ...base, deviceId: 'a', opId: '1' }), -1);
  // 缺省字段按 '' 处理
  assert.equal(compareOps({}, { normalizedUpdatedAt: 1 }), -1);
  assert.equal(compareOps({}, {}), 0);
  // normalizedUpdatedAt 优先于 updatedAt
  assert.equal(compareOps({ normalizedUpdatedAt: 1, updatedAt: 999 }, { normalizedUpdatedAt: 2, updatedAt: 0 }), -1);
});

test('夹具 protocol.json :: entityIds 构造器抛错与解析器返回 null', () => {
  const fixture = loadConformance('protocol.json');
  const builders = {
    libraryEntityId,
    progressEntityId,
    resumePointerEntityId,
    watchEntityId,
    settingsEntityId,
    deviceEntityId,
    downloadEntityId,
  };
  assert.ok(fixture.entityIds.length >= 12);
  for (const entry of fixture.entityIds) {
    if (entry.builder) {
      const builder = builders[entry.builder];
      assert.equal(typeof builder, 'function', `${entry.name}: 未知构造器 ${entry.builder}`);
      if (entry.throws) {
        assert.throws(() => builder(...entry.args), TypeError, `${entry.name}: 应抛 TypeError`);
      } else {
        const actual = builder(...entry.args);
        assert.equal(actual, entry.expected, `${entry.name}: 构造结果`);
        if (entry.parsed) {
          assert.deepEqual(parseEntityId(actual), entry.parsed, `${entry.name}: 解析结果`);
          assert.equal(entityIdMatchesEntity(entry.parsed.entity, actual), true, `${entry.name}: entityIdMatchesEntity`);
        }
      }
    } else if (Object.prototype.hasOwnProperty.call(entry, 'parse')) {
      assert.deepEqual(parseEntityId(entry.parse), entry.expected, `${entry.name}: parseEntityId`);
    }
  }
});

test('实体 ID 构造器：非法输入抛 TypeError；超长/控制字符被拒绝', () => {
  assert.throws(() => libraryEntityId(null), TypeError);
  assert.throws(() => libraryEntityId(123), TypeError);
  assert.throws(() => progressEntityId('s1', undefined), TypeError);
  assert.throws(() => downloadEntityId('dev-a', ''), TypeError);
  assert.throws(() => deviceEntityId('dev:a'), TypeError);
  assert.throws(() => watchEntityId('s1', 'v\n1'), TypeError);
  assert.equal(parseEntityId('x'.repeat(300)), null);
  assert.equal(parseEntityId(`library:${'x'.repeat(200)}`), null);
  assert.equal(parseEntityId(123), null);
  assert.equal(parseEntityId(null), null);
  assert.equal(entityIdMatchesEntity('library', 'library:s1'), true);
  assert.equal(entityIdMatchesEntity('watch', 'library:s1'), false);
  assert.equal(entityIdMatchesEntity('library', 'garbage'), false);
  // 同系列不同实体的 ID 不可混淆
  assert.equal(parseEntityId('series:s1:resume').entity, 'resumePointer');
  assert.equal(parseEntityId('series:s1:episode:v1').entity, 'playbackProgress');
  assert.equal(parseEntityId('watch:s1:v1').entity, 'watch');
});

test('夹具 protocol.json :: validateChange', () => {
  const fixture = loadConformance('protocol.json');
  assert.ok(fixture.validateChange.length >= 8);
  for (const entry of fixture.validateChange) {
    const options = entry.allowDataVersion === true ? { allowDataVersion: true } : undefined;
    const outcome = validateChange(entry.change, options);
    assert.equal(outcome.valid, entry.expected.valid, `${entry.name}: valid（errors=${outcome.errors.join(',')}）`);
    if (entry.expected.error) {
      assert.ok(outcome.errors.includes(entry.expected.error), `${entry.name}: 应包含错误 ${entry.expected.error}，实际 ${outcome.errors.join(',')}`);
    }
  }
});

test('validateChange 细项：非对象、缺字段、类型、dataVersion 显式 undefined、非多值报错', () => {
  assert.deepEqual(validateChange(null), { valid: false, errors: ['CHANGE_NOT_OBJECT'] });
  assert.deepEqual(validateChange([]), { valid: false, errors: ['CHANGE_NOT_OBJECT'] });
  assert.deepEqual(validateChange(validChange()), { valid: true, errors: [] });
  // dataVersion: undefined 视为未携带
  assert.equal(validateChange(validChange({ dataVersion: undefined })).valid, true);
  // dataVersion: null/0 一律拒绝
  assert.deepEqual(validateChange(validChange({ dataVersion: null })).errors, ['DATA_VERSION_NOT_ALLOWED']);
  assert.deepEqual(validateChange(validChange({ dataVersion: 0 })).errors, ['DATA_VERSION_NOT_ALLOWED']);
  // 多个错误同时报告
  const many = validateChange({});
  assert.equal(many.valid, false);
  for (const code of ['PROTOCOL_VERSION_INVALID', 'OP_ID_INVALID', 'ENTITY_INVALID', 'ENTITY_ID_INVALID', 'FIELDS_INVALID', 'BASE_VERSION_INVALID', 'UPDATED_AT_INVALID', 'DEVICE_ID_INVALID', 'TOMBSTONE_INVALID']) {
    assert.ok(many.errors.includes(code), `缺字段应报告 ${code}`);
  }
  // baseVersion 必须是整数（0 合法，1.5/-1/字符串非法）
  assert.equal(validateChange(validChange({ baseVersion: 0 })).valid, true);
  assert.equal(validateChange(validChange({ baseVersion: 1.5 })).valid, false);
  assert.equal(validateChange(validChange({ baseVersion: '1' })).valid, false);
  // updatedAt NaN 非法
  assert.equal(validateChange(validChange({ updatedAt: Number.NaN })).valid, false);
  // entityId 与 entity 必须匹配
  assert.ok(validateChange(validChange({ entity: 'settings', entityId: 'settings:user', fields: {} })).valid);
  assert.ok(validateChange(validChange({ entity: 'settings', entityId: 'library:s1' })).errors.includes('ENTITY_ID_MISMATCH'));
  // 非普通对象 fields（Date / Map 类）拒绝
  assert.ok(validateChange(validChange({ fields: new Date() })).errors.includes('FIELDS_INVALID'));
  assert.ok(validateChange(validChange({ fields: null })).errors.includes('FIELDS_INVALID'));
});
