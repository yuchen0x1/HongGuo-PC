// HongGuo Sync 服务端端到端测试。
// 真实 createSyncService（落盘 state.json 到 .local/analysis/platform-sync-check/<随机>）+ 真实 createSyncClient，
// 通过进程内 HTTP 风格适配器驱动；不启动真实网络端口，不依赖系统时钟（全部注入 clock）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createSyncService } from '../index.mjs';
import { createSyncClient } from '../../../src/core/sync/client-engine.mjs';
import { makeTempDir, removeTempDir, makeMemoryStorage, sortedStrings } from '../../../src/core/__tests__/sync-test-utils.mjs';

const DAY = 24 * 3600 * 1000;
const T0 = 1_790_000_000_000;
const SKEW = 5 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN_RE = /^[0-9a-f]{64}$/;
const PUBLIC_RECORD_KEYS = ['dataVersion', 'deviceId', 'entity', 'entityId', 'fields', 'tombstone', 'updatedAt'];

function sha256Hex(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createClock(start = T0) {
  let value = start;
  return {
    now: () => value,
    advance: (ms) => {
      value += ms;
    },
    set: (next) => {
      value = next;
    },
  };
}

function createService(clock, overrides = {}) {
  const { dataDir, ...rest } = overrides;
  const dir = dataDir || makeTempDir('sync-e2e');
  const service = createSyncService({ dataDir: dir, clock: clock.now, ...rest });
  return { service, dir };
}

// HTTP 风格调用：headers 大小写不敏感（服务端 normalizeHeaders），token → Authorization: Bearer。
function call(service, { method = 'GET', path: requestPath, token, body, headers = {}, query } = {}) {
  const merged = { ...headers };
  if (token) merged.authorization = `Bearer ${token}`;
  const request = { method, path: requestPath, headers: merged };
  if (body !== undefined) request.body = body;
  if (query !== undefined) request.query = query;
  return service.handle(request);
}

let rawOpSequence = 0;
function rawOp(clock, entity, entityId, fields = {}, extra = {}) {
  rawOpSequence += 1;
  return {
    protocolVersion: '1.0',
    opId: `raw-op-${rawOpSequence}`,
    entity,
    entityId,
    fields,
    baseVersion: 0,
    updatedAt: clock.now(),
    deviceId: 'raw-device',
    tombstone: false,
    ...extra,
  };
}

async function registerRaw(service, clock, options = {}) {
  const body = {
    deviceName: options.deviceName || 'e2e-raw',
    platform: options.platform || 'node-test',
    appVersion: '1.0.0',
    protocolVersion: options.protocolVersion || '1.0',
  };
  if (options.setupKey !== undefined) body.setupKey = options.setupKey;
  const response = await call(service, { method: 'POST', path: '/register', body, headers: options.headers });
  return { response, deviceId: response.body?.data?.deviceId, token: response.body?.data?.token };
}

function rawPush(service, token, deviceId, ops, extra = {}) {
  const body = { protocolVersion: '1.0', deviceId, ops, ...extra };
  return call(service, { method: 'POST', path: '/push', token, body });
}

function rawHeartbeat(service, token, deviceId, cursor, extra = {}) {
  const body = { protocolVersion: '1.0', deviceId, cursor, ...extra };
  return call(service, { method: 'POST', path: '/heartbeat', token, body });
}

// 进程内 transport：把客户端的 { method, path, headers, body } 直接交给 service.handle；
// state.offline 为 true 时抛错模拟断网。
function createTransport(service) {
  const state = { offline: false };
  const log = [];
  return {
    state,
    log,
    async request(req) {
      log.push({ method: req.method, path: req.path, token: req.token ?? null, body: clone(req.body) });
      if (state.offline) throw new Error('offline');
      return service.handle({
        method: req.method,
        path: req.path,
        headers: clone(req.headers || {}),
        body: clone(req.body),
      });
    },
  };
}

let clientSequence = 0;
function makeClient(service, options = {}) {
  const transport = options.transport || createTransport(service);
  const storage = options.storage || makeMemoryStorage();
  // 每个客户端默认带全局唯一 tag：opId 在服务端全局幂等，多个客户端/多次构造不得生成相同 opId。
  const tag = options.tag || `c${++clientSequence}`;
  let seq = 0;
  const client = createSyncClient({
    transport,
    storage,
    clock: options.clock || (() => T0),
    generateId: options.generateId || ((prefix) => `${prefix}-${tag}-${++seq}`),
    deviceName: options.deviceName || 'e2e-client',
    platform: options.platform || 'node-test',
    appVersion: '1.0.0',
    namespace: options.namespace,
    setupKey: options.setupKey,
    protocolVersion: options.protocolVersion,
    deviceId: options.deviceId,
  });
  return { client, transport, storage };
}

function assertError(response, status, code, retryable = false) {
  assert.equal(response.status, status, `HTTP 状态码应为 ${status}: ${JSON.stringify(response.body)}`);
  assert.equal(response.body.ok, false);
  assert.equal(response.body.error.code, code);
  assert.equal(response.body.error.retryable, retryable);
}

// ---------------------------------------------------------------------------
// 1. 健康检查、注册、令牌只返回一次、state.json 不落明文
// ---------------------------------------------------------------------------

test('健康检查免认证；注册发放 UUID deviceId 与 32 字节随机 hex 令牌，服务端只存 sha256，明文仅返回一次', async () => {
  const clock = createClock();
  const { service, dir } = createService(clock);
  try {
    const health = await call(service, { path: '/health' });
    assert.equal(health.status, 200);
    assert.deepEqual(health.body, { ok: true, data: { service: 'hongguo-sync', protocolVersion: '1.0', cursor: 0 } });

    const a = await registerRaw(service, clock, { deviceName: '设备 A' });
    assert.equal(a.response.status, 201);
    assert.match(a.deviceId, UUID_RE);
    assert.match(a.token, TOKEN_RE);
    assert.equal(a.response.body.data.protocol.version, '1.0');
    assert.equal(a.response.body.data.cursor, 0);
    assert.equal(JSON.stringify(a.response.body.data).includes('tokenHash'), false);

    const b = await registerRaw(service, clock, { deviceName: '设备 B' });
    assert.equal(b.response.status, 201);
    assert.notEqual(b.deviceId, a.deviceId);
    assert.notEqual(b.token, a.token);

    // state.json：只有 state.json（无残留临时文件），只出现 token 的 sha256，不出现明文。
    const files = fs.readdirSync(dir);
    assert.deepEqual(files, ['state.json']);
    const text = fs.readFileSync(path.join(dir, 'state.json'), 'utf8');
    assert.equal(text.includes(a.token), false, 'state.json 不得包含令牌明文');
    assert.equal(text.includes(b.token), false, 'state.json 不得包含令牌明文');
    const state = JSON.parse(text);
    assert.equal(state.devices[a.deviceId].tokenHash, sha256Hex(a.token));
    assert.equal(state.devices[b.deviceId].tokenHash, sha256Hex(b.token));
    assert.equal(state.devices[a.deviceId].token, undefined);

    // 注册校验：只有 protocolVersion 必填；缺 protocolVersion / 缺请求体 → 400；deviceName 缺省时给默认名
    assertError(await call(service, { method: 'POST', path: '/register', body: { deviceName: 'x' } }), 400, 'VALIDATION_ERROR');
    assertError(await call(service, { method: 'POST', path: '/register', body: {} }), 400, 'VALIDATION_ERROR');
    assertError(await call(service, { method: 'POST', path: '/register' }), 400, 'VALIDATION_ERROR');
    assertError(await call(service, { path: '/register' }), 405, 'VALIDATION_ERROR');
    const minimal = await call(service, { method: 'POST', path: '/register', body: { protocolVersion: '1.0' } });
    assert.equal(minimal.status, 201);
    const minimalDevices = (await call(service, { path: '/devices', token: a.token })).body.data.devices;
    assert.equal(minimalDevices.find((d) => d.deviceId === minimal.body.data.deviceId).name, '未命名设备');

    // 设备名等标签被清洗并限长
    const weird = await call(service, {
      method: 'POST',
      path: '/register',
      body: { protocolVersion: '1.0', deviceName: ` 坏\u0000名字${'x'.repeat(300)} `, platform: 'p'.repeat(100), appVersion: 'v'.repeat(200) },
    });
    assert.equal(weird.status, 201);
    const devices = await call(service, { path: '/devices', token: a.token });
    const weirdDevice = devices.body.data.devices.find((d) => d.deviceId === weird.body.data.deviceId);
    assert.equal(weirdDevice.name.includes('\u0000'), false);
    assert.ok(weirdDevice.name.length <= 120);
    assert.ok(weirdDevice.platform.length <= 32);
    assert.ok(weirdDevice.appVersion.length <= 64);
    assert.equal(JSON.stringify(devices.body).includes('tokenHash'), false);
    assert.equal(JSON.stringify(devices.body).includes(a.token), false);
  } finally {
    await service.close();
    removeTempDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 2. setupKey：恒定时间比较（行为面）、注册与撤销
// ---------------------------------------------------------------------------

test('setupKey：注册与撤销需正确部署密钥（body 或 X-HongGuo-Setup-Key 头），缺失/错误一律 403', async () => {
  const clock = createClock();
  const SETUP_KEY = 'deploy-setup-key-0123456789';
  const { service, dir } = createService(clock, { setupKey: SETUP_KEY });
  try {
    assertError(await call(service, { method: 'POST', path: '/register', body: { protocolVersion: '1.0' } }), 403, 'PERMISSION_DENIED');
    assertError(
      await call(service, { method: 'POST', path: '/register', body: { protocolVersion: '1.0', setupKey: `${SETUP_KEY}x` } }),
      403,
      'PERMISSION_DENIED',
    );
    assertError(
      await call(service, { method: 'POST', path: '/register', headers: { 'X-HongGuo-Setup-Key': 'wrong' }, body: { protocolVersion: '1.0' } }),
      403,
      'PERMISSION_DENIED',
    );
    const viaBody = await registerRaw(service, clock, { setupKey: SETUP_KEY });
    assert.equal(viaBody.response.status, 201);
    const viaHeader = await registerRaw(service, clock, { headers: { 'x-hongguo-setup-key': SETUP_KEY } });
    assert.equal(viaHeader.response.status, 201);
    assert.notEqual(viaHeader.deviceId, viaBody.deviceId);

    // 撤销：配置了 setupKey 时必须带正确密钥（没有有效令牌也可）；缺失/错误 403；正确 200。
    assertError(
      await call(service, { method: 'POST', path: '/devices/revoke', token: viaBody.token, body: { deviceId: viaHeader.deviceId } }),
      403,
      'PERMISSION_DENIED',
    );
    assertError(
      await call(service, { method: 'POST', path: '/devices/revoke', body: { deviceId: viaHeader.deviceId, setupKey: 'nope' } }),
      403,
      'PERMISSION_DENIED',
    );
    const revoked = await call(service, {
      method: 'POST',
      path: '/devices/revoke',
      headers: { 'X-HongGuo-Setup-Key': SETUP_KEY },
      body: { deviceId: viaHeader.deviceId },
    });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.data.revoked, true);
    assert.equal(revoked.body.data.device.deviceId, viaHeader.deviceId);
    assert.equal(revoked.body.data.device.revokedAt, clock.now());

    // 被撤销设备的令牌立即失效；另一台设备仍有效
    assertError(await rawPush(service, viaHeader.token, viaHeader.deviceId, []), 403, 'PERMISSION_DENIED');
    assert.equal((await call(service, { path: '/devices', token: viaBody.token })).status, 200);
    // 再次撤销幂等：revokedAt 不变
    clock.advance(1000);
    const again = await call(service, {
      method: 'POST',
      path: '/devices/revoke',
      body: { deviceId: viaHeader.deviceId, setupKey: SETUP_KEY },
    });
    assert.equal(again.status, 200);
    assert.equal(again.body.data.device.revokedAt, revoked.body.data.device.revokedAt);
  } finally {
    await service.close();
    removeTempDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 3. 认证、授权、协议协商与路由错误
// ---------------------------------------------------------------------------

test('认证与请求校验：401/403/400、deviceId 与令牌绑定、协议不兼容 400、推送上限 200、路由 404/405', async () => {
  const clock = createClock();
  const { service, dir } = createService(clock);
  try {
    const a = await registerRaw(service, clock, { deviceName: 'A' });
    const b = await registerRaw(service, clock, { deviceName: 'B' });
    const validOp = () => rawOp(clock, 'library', 'library:auth-1', { favorite: true }, { deviceId: a.deviceId });

    // 无令牌 / 非法令牌格式 / 未知令牌
    assertError(await rawPush(service, null, a.deviceId, [validOp()]), 401, 'AUTH_REQUIRED');
    assertError(await call(service, { method: 'POST', path: '/push', headers: { authorization: 'Basic abc' }, body: {} }), 401, 'AUTH_REQUIRED');
    assertError(await rawPush(service, 'short', a.deviceId, []), 401, 'AUTH_REQUIRED');
    assertError(await rawPush(service, 'f'.repeat(64), a.deviceId, []), 401, 'AUTH_REQUIRED');
    assertError(await rawPush(service, `${'a'.repeat(63)}x`, a.deviceId, []), 401, 'AUTH_REQUIRED');
    assertError(await call(service, { path: '/pull?since=0' }), 401, 'AUTH_REQUIRED');
    assertError(await call(service, { path: '/snapshot' }), 401, 'AUTH_REQUIRED');
    assertError(await call(service, { method: 'POST', path: '/heartbeat', body: {} }), 401, 'AUTH_REQUIRED');
    assertError(await call(service, { path: '/devices' }), 401, 'AUTH_REQUIRED');

    // 令牌与 deviceId 绑定：A 的令牌冒用 B 的 deviceId → 403
    assertError(await rawPush(service, a.token, b.deviceId, [validOp()]), 403, 'PERMISSION_DENIED');
    assertError(await rawHeartbeat(service, a.token, b.deviceId, 0), 403, 'PERMISSION_DENIED');
    // 大小写/多余空格容忍
    const lower = await call(service, {
      method: 'POST',
      path: '/push',
      headers: { Authorization: `bearer   ${a.token}` },
      body: { protocolVersion: '1.0', deviceId: a.deviceId, ops: [validOp()] },
    });
    assert.equal(lower.status, 200);
    assert.equal(lower.body.data.results[0].status, 'applied');

    // 请求体校验
    assertError(await rawPush(service, a.token, a.deviceId, 'not-array'), 400, 'VALIDATION_ERROR');
    assertError(await call(service, { method: 'POST', path: '/push', token: a.token, body: ['array'] }), 400, 'VALIDATION_ERROR');
    assertError(await call(service, { method: 'POST', path: '/push', token: a.token, body: { protocolVersion: '1.0', ops: [] } }), 400, 'VALIDATION_ERROR');
    assertError(await rawPush(service, a.token, '', []), 400, 'VALIDATION_ERROR');
    const tooMany = Array.from({ length: 201 }, (_, i) => rawOp(clock, 'library', `library:too-many-${i}`, { favorite: true }, { deviceId: a.deviceId }));
    assertError(await rawPush(service, a.token, a.deviceId, tooMany), 400, 'VALIDATION_ERROR');
    const exactly200 = Array.from({ length: 200 }, (_, i) => rawOp(clock, 'library', `library:ok200-${i}`, { favorite: true }, { deviceId: a.deviceId }));
    const ok200 = await rawPush(service, a.token, a.deviceId, exactly200);
    assert.equal(ok200.status, 200);
    assert.equal(ok200.body.data.results.every((r) => r.status === 'applied'), true);

    // 协议协商：缺失 → 400 VALIDATION_ERROR；主版本不一致 → 400 PROTOCOL_INCOMPATIBLE
    assertError(
      await call(service, { method: 'POST', path: '/push', token: a.token, body: { deviceId: a.deviceId, ops: [] } }),
      400,
      'VALIDATION_ERROR',
    );
    for (const bad of ['2.0', '0.9', '3.1', '1', '1.0.0', 'abc', '']) {
      const response = await call(service, {
        method: 'POST',
        path: '/push',
        token: a.token,
        body: { protocolVersion: bad, deviceId: a.deviceId, ops: [] },
      });
      if (bad === '') {
        assertError(response, 400, 'VALIDATION_ERROR');
      } else {
        assertError(response, 400, 'PROTOCOL_INCOMPATIBLE');
        assert.equal(response.body.error.details.server.version, '1.0');
      }
    }
    // 同主版本更高次版本：按 N/N-1 次版本加法接受
    const minorHigher = await call(service, {
      method: 'POST',
      path: '/push',
      token: a.token,
      body: { protocolVersion: '1.2', deviceId: a.deviceId, ops: [] },
    });
    assert.equal(minorHigher.status, 200);
    const registerIncompatible = await call(service, {
      method: 'POST',
      path: '/register',
      body: { protocolVersion: '2.0', deviceName: 'future' },
    });
    assertError(registerIncompatible, 400, 'PROTOCOL_INCOMPATIBLE');
    assertError(await rawHeartbeat(service, a.token, a.deviceId, 0, { protocolVersion: '9.0' }), 400, 'PROTOCOL_INCOMPATIBLE');
    assertError(await call(service, { method: 'POST', path: '/heartbeat', token: a.token, body: { protocolVersion: '1.0', deviceId: a.deviceId } }), 400, 'VALIDATION_ERROR');
    assertError(await rawHeartbeat(service, a.token, a.deviceId, 'abc'), 400, 'VALIDATION_ERROR');
    assertError(await rawHeartbeat(service, a.token, a.deviceId, '-1'), 400, 'VALIDATION_ERROR');
    assertError(await rawHeartbeat(service, a.token, a.deviceId, 1.5), 400, 'VALIDATION_ERROR');
    assertError(await rawHeartbeat(service, a.token, a.deviceId, 0, { protocolVersion: undefined }), 400, 'VALIDATION_ERROR');

    // 路由与方法
    assertError(await call(service, { path: '/nope' }), 404, 'NOT_FOUND');
    assertError(await call(service, { method: 'POST', path: '/nope', token: a.token, body: {} }), 404, 'NOT_FOUND');
    assertError(await call(service, { path: '/push', token: a.token }), 405, 'VALIDATION_ERROR');
    assertError(await call(service, { method: 'POST', path: '/pull', token: a.token }), 405, 'VALIDATION_ERROR');
    assertError(await call(service, { path: '/register' }), 405, 'VALIDATION_ERROR');
    assertError(await call(service, { method: 'DELETE', path: '/health' }), 405, 'VALIDATION_ERROR');
  } finally {
    await service.close();
    removeTempDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 4. push 逐 op 校验回执、dataVersion 剥离、opId 幂等
// ---------------------------------------------------------------------------

test('push：逐 op 校验（非法仅自身 rejected VALIDATION_ERROR 且不消耗版本）；客户端 dataVersion 被剥离；opId 幂等返回首次回执', async () => {
  const clock = createClock();
  const { service, dir } = createService(clock);
  try {
    const a = await registerRaw(service, clock, { deviceName: 'A' });
    const ops = [
      rawOp(clock, 'library', 'library:p1', { favorite: true }, { opId: 'p1', deviceId: a.deviceId }),
      rawOp(clock, 'bogus', 'bogus:p2', { favorite: true }, { opId: 'p2', deviceId: a.deviceId }),
      { ...rawOp(clock, 'library', 'library:p3', {}, { opId: 'p3', deviceId: a.deviceId }), fields: 'not-an-object' },
      rawOp(clock, 'library', 'library:p4', { favorite: true, title: '带伪造版本' }, { opId: 'p4', deviceId: a.deviceId, dataVersion: 999 }),
      rawOp(clock, 'library', 'library:p5', { favorite: true, title: '非法时间' }, { opId: 'p5', deviceId: a.deviceId, updatedAt: 'not-a-number' }),
      rawOp(clock, 'library', 'library:p6', { favorite: true }, { opId: 'p6', deviceId: a.deviceId, baseVersion: 2 }),
      null,
    ];
    const first = await rawPush(service, a.token, a.deviceId, ops);
    assert.equal(first.status, 200);
    const results = first.body.data.results;
    assert.equal(results.length, 7);
    assert.deepEqual(results[0], { opId: 'p1', status: 'applied', dataVersion: 1, reason: 'CREATED' });
    assert.equal(results[1].opId, 'p2');
    assert.equal(results[1].status, 'rejected');
    assert.equal(results[1].code, 'VALIDATION_ERROR');
    assert.equal(results[1].dataVersion, 1);
    assert.equal(results[2].status, 'rejected');
    assert.equal(results[2].code, 'VALIDATION_ERROR');
    assert.equal(results[2].dataVersion, 1);
    // 伪造 dataVersion 被忽略（剥离后按正常操作处理并由服务端分配版本 2）
    assert.equal(results[3].status, 'applied');
    assert.equal(results[3].dataVersion, 2);
    assert.equal(results[3].reason, 'CREATED');
    // 负 updatedAt 校验失败；基于不存在记录的 baseVersion>0 不复活/不创建 → ignored STALE_BASE；null op 拒绝
    assert.equal(results[4].status, 'rejected');
    assert.equal(results[4].code, 'VALIDATION_ERROR');
    assert.equal(results[5].status, 'ignored');
    assert.equal(results[5].reason, 'STALE_BASE');
    assert.equal(results[5].dataVersion, 2);
    assert.equal(results[6].status, 'rejected');
    assert.equal(results[6].code, 'VALIDATION_ERROR');
    assert.equal(results[6].opId, '');

    // 只有 p1、p4 被应用：cursor=2，记录 2 条
    const health = await call(service, { path: '/health' });
    assert.equal(health.body.data.cursor, 2);
    const snap = await call(service, { path: '/snapshot', token: a.token });
    assert.deepEqual(snap.body.data.records.map((r) => r.entityId), ['library:p1', 'library:p4']);
    assert.equal(snap.body.data.records[1].dataVersion, 2);
    assert.equal(snap.body.data.records[1].fields.title, '带伪造版本');

    // 重复推送同批：全部返回首次回执（含 rejected 的失败回执），不改变状态、不消耗版本
    const snapshotBefore = fs.readFileSync(path.join(dir, 'state.json'), 'utf8');
    const second = await rawPush(service, a.token, a.deviceId, ops);
    assert.equal(second.status, 200);
    assert.deepEqual(second.body.data.results, results);
    assert.equal(second.body.data.cursor, 2);
    assert.equal((await call(service, { path: '/health' })).body.data.cursor, 2);
    assert.equal(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'), snapshotBefore, '幂等重推后 state.json 不应变化');

    // 同 opId 但载荷不同：仍返回首次回执
    const differentPayload = rawOp(clock, 'library', 'library:other', { favorite: false }, { opId: 'p1', deviceId: a.deviceId });
    const third = await rawPush(service, a.token, a.deviceId, [differentPayload]);
    assert.deepEqual(third.body.data.results[0], results[0]);
    assert.equal((await call(service, { path: '/snapshot', token: a.token })).body.data.records.length, 2);
  } finally {
    await service.close();
    removeTempDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 5. pull：游标校验、分页、limit 上限、公载荷（不含 fieldMeta/lastOpId）
// ---------------------------------------------------------------------------

test('pull：since 缺省/非法/超前 400；dataVersion 升序分页与 hasMore；limit 受 maxPullLimit 限制；公载荷不含内部字段', async () => {
  const clock = createClock();
  const { service, dir } = createService(clock, { maxPullLimit: 3 });
  try {
    const a = await registerRaw(service, clock, { deviceName: 'A' });
    const ops = [];
    for (let i = 0; i < 7; i += 1) {
      ops.push(rawOp(clock, 'library', `library:s${i}`, { favorite: i % 2 === 0, title: `剧 ${i}` }, { deviceId: a.deviceId }));
      clock.advance(10);
    }
    const pushed = await rawPush(service, a.token, a.deviceId, ops);
    assert.equal(pushed.body.data.cursor, 7);
    // 写后立即推送 7 条：cursor=7

    for (const qs of ['', '?since=', '?since=abc', '?since=-1', '?since=1.5', '?since=8', '?since=9']) {
      const response = await call(service, { path: `/pull${qs}`, token: a.token });
      assertError(response, 400, 'VALIDATION_ERROR');
    }

    const page1 = await call(service, { path: '/pull?since=0&limit=100', token: a.token });
    assert.equal(page1.status, 200);
    assert.equal(page1.body.data.changes.length, 3, 'limit 应被 maxPullLimit=3 夹住');
    assert.deepEqual(page1.body.data.changes.map((r) => r.dataVersion), [1, 2, 3]);
    assert.deepEqual(page1.body.data.changes.map((r) => r.entityId), ['library:s0', 'library:s1', 'library:s2']);
    assert.equal(page1.body.data.cursor, 3);
    assert.equal(page1.body.data.hasMore, true);

    const page2 = await call(service, { path: '/pull?since=3&limit=3', token: a.token });
    assert.deepEqual(page2.body.data.changes.map((r) => r.dataVersion), [4, 5, 6]);
    assert.equal(page2.body.data.cursor, 6);
    assert.equal(page2.body.data.hasMore, true);

    const page3 = await call(service, { path: '/pull?since=6&limit=3', token: a.token });
    assert.deepEqual(page3.body.data.changes.map((r) => r.dataVersion), [7]);
    assert.equal(page3.body.data.cursor, 7);
    assert.equal(page3.body.data.hasMore, false);

    // limit 缺省/非法/0 → 默认值（仍受 maxPullLimit 限制）
    const defaulted = await call(service, { path: '/pull?since=0&limit=0', token: a.token });
    assert.equal(defaulted.body.data.changes.length, 3);
    assert.equal(defaulted.body.data.hasMore, true);
    const badLimit = await call(service, { path: '/pull?since=0&limit=abc', token: a.token });
    assert.equal(badLimit.body.data.changes.length, 3);
    // query 通过 request.query 传入（大小写/无 ? 路径同样生效）
    const viaQuery = await call(service, { path: '/pull', token: a.token, query: { since: '5', limit: 2 } });
    assert.deepEqual(viaQuery.body.data.changes.map((r) => r.entityId), ['library:s5', 'library:s6']);
    assert.equal(viaQuery.body.data.hasMore, false);

    // 公载荷字段白名单：不含 fieldMeta/lastOpId；非墓碑不含 deletedAt
    for (const record of page1.body.data.changes) {
      assert.deepEqual(sortedStrings(Object.keys(record)), PUBLIC_RECORD_KEYS);
      assert.equal(Object.prototype.hasOwnProperty.call(record, 'fieldMeta'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(record, 'lastOpId'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(record, 'deletedAt'), false);
    }
    // 服务端内部 state.json 确实保存了 fieldMeta 等内部字段（仅不对外暴露）
    const internal = fs.readFileSync(path.join(dir, 'state.json'), 'utf8');
    assert.equal(internal.includes('"fieldMeta"'), true);
    assert.equal(internal.includes('"lastOpId"'), true);

    // 墓碑：公载荷带 tombstone + deletedAt（= 服务端确认时刻），仍不含内部字段
    clock.advance(500);
    const delAt = clock.now();
    const deleted = await rawPush(service, a.token, a.deviceId, [
      rawOp(clock, 'library', 'library:s3', {}, { deviceId: a.deviceId, tombstone: true, baseVersion: 4 }),
    ]);
    assert.equal(deleted.body.data.results[0].status, 'applied');
    assert.equal(deleted.body.data.results[0].dataVersion, 8);
    const afterDelete = await call(service, { path: '/pull?since=7&limit=10', token: a.token });
    assert.equal(afterDelete.body.data.changes.length, 1);
    const tomb = afterDelete.body.data.changes[0];
    assert.deepEqual(sortedStrings(Object.keys(tomb)), [...PUBLIC_RECORD_KEYS, 'deletedAt'].sort());
    assert.equal(tomb.tombstone, true);
    assert.equal(tomb.deletedAt, delAt);
    assert.equal(tomb.dataVersion, 8);

    // 未确认游标处无新数据：since=游标 → 空页
    const empty = await call(service, { path: '/pull?since=8', token: a.token });
    assert.deepEqual(empty.body.data.changes, []);
    assert.equal(empty.body.data.cursor, 8);
    assert.equal(empty.body.data.hasMore, false);
  } finally {
    await service.close();
    removeTempDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 6. 全实体往返：快照与 pull 覆盖 7 种实体；敏感/设备本地字段被剥离
// ---------------------------------------------------------------------------

test('7 种实体经 push → snapshot/pull 往返：白名单剥离（settings 设备本地、device 可信字段、download 本机路径）', async () => {
  const clock = createClock();
  const { service, dir } = createService(clock);
  try {
    const a = await registerRaw(service, clock, { deviceName: '设备 A' });
    const b = await registerRaw(service, clock, { deviceName: '设备 B' });
    const t0 = clock.now();
    const ops = [
      rawOp(clock, 'library', 'library:s1', { favorite: true, title: '剧一', coverUrl: 'https://cover.example/1.jpg' }, { opId: 'e-lib', deviceId: a.deviceId }),
      rawOp(clock, 'watch', 'watch:s1:e1', { watched: true, generation: 1 }, { opId: 'e-watch', deviceId: a.deviceId }),
      rawOp(clock, 'playbackProgress', 'series:s1:episode:e1', { vid: 'e1', vidIndex: 0, positionSec: 42, durationSec: 600, completed: false, intent: 'seek', resetGeneration: 0 }, { opId: 'e-prog', deviceId: a.deviceId }),
      rawOp(clock, 'resumePointer', 'series:s1:resume', { vid: 'e1', vidIndex: 0, positionSec: 42 }, { opId: 'e-resume', deviceId: a.deviceId }),
      rawOp(clock, 'settings', 'settings:user', {
        locale: 'zh-CN',
        theme: 'dark',
        playback: { autoNext: true, volume: 0.5, defaultQuality: '1080p' },
        notifications: { enabled: true },
        proxy: 'http://127.0.0.1:7890',
        downloadDirectory: 'D:/local/downloads',
        windowBounds: { width: 1200, height: 800 },
        gpuSafeMode: true,
      }, { opId: 'e-settings', deviceId: a.deviceId }),
      rawOp(clock, 'device', `device:${a.deviceId}`, { name: '设备 A', platform: 'win32', appVersion: '1.0.0', buildNumber: '42', deviceId: 'spoofed', trusted: true, token: 'leak' }, { opId: 'e-device', deviceId: a.deviceId }),
      rawOp(clock, 'download', `download:${a.deviceId}:task-1`, { seriesId: 's1', episodeVid: 'e1', vidIndex: 0, title: '第 1 集', quality: '1080p', status: 'completed', progress: 1, createdAt: t0, destination: 'D:/secret/path', url: 'https://secret.example/file', headers: { authorization: 'x' } }, { opId: 'e-download', deviceId: a.deviceId }),
    ];
    const pushed = await rawPush(service, a.token, a.deviceId, ops);
    assert.equal(pushed.status, 200);
    assert.equal(pushed.body.data.cursor, 7);
    for (const receipt of pushed.body.data.results) {
      assert.equal(receipt.status, 'applied', `${receipt.opId} 应 applied: ${JSON.stringify(receipt)}`);
    }
    const byOp = Object.fromEntries(pushed.body.data.results.map((r) => [r.opId, r]));
    assert.equal(byOp['e-lib'].reason, 'CREATED');
    assert.equal(byOp['e-watch'].reason, 'WATCHED');
    // 设备本地 settings 与未知字段被忽略
    assert.ok(byOp['e-settings'].ignoredFields.includes('proxy'));
    assert.ok(byOp['e-settings'].ignoredFields.includes('downloadDirectory'));
    assert.ok(byOp['e-settings'].ignoredFields.some((key) => key === 'windowBounds' || key.startsWith('windowBounds.')));
    assert.ok(byOp['e-settings'].ignoredFields.includes('gpuSafeMode'));
    assert.ok(byOp['e-device'].ignoredFields.includes('trusted'));
    assert.ok(byOp['e-device'].ignoredFields.includes('deviceId'));
    assert.ok(byOp['e-download'].ignoredFields.includes('destination'));
    assert.ok(byOp['e-download'].ignoredFields.includes('url'));
    assert.ok(byOp['e-download'].ignoredFields.includes('headers'));

    const snap = await call(service, { path: '/snapshot', token: b.token });
    assert.equal(snap.status, 200);
    assert.equal(snap.body.data.cursor, 7);
    assert.equal(snap.body.data.protocol.version, '1.0');
    const records = snap.body.data.records;
    assert.deepEqual(records.map((r) => r.dataVersion), [1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(records.map((r) => r.entity), ['library', 'watch', 'playbackProgress', 'resumePointer', 'settings', 'device', 'download']);
    const byEntity = Object.fromEntries(records.map((r) => [r.entity, r]));

    assert.deepEqual(byEntity.library.fields, { favorite: true, title: '剧一', coverUrl: 'https://cover.example/1.jpg' });
    assert.equal(byEntity.watch.tombstone, false);
    assert.equal(byEntity.watch.fields.watched, true);
    assert.equal(byEntity.playbackProgress.fields.positionSec, 42);
    assert.equal(byEntity.playbackProgress.fields.intent, 'seek');
    assert.equal(byEntity.playbackProgress.fields.completed, false);
    assert.deepEqual(byEntity.resumePointer.fields, { vid: 'e1', vidIndex: 0, positionSec: 42 });
    assert.deepEqual(byEntity.settings.fields, {
      locale: 'zh-CN',
      theme: 'dark',
      'playback.autoNext': true,
      'playback.volume': 0.5,
      'playback.defaultQuality': '1080p',
      'notifications.enabled': true,
    });
    assert.deepEqual(byEntity.device.fields, { name: '设备 A', platform: 'win32', appVersion: '1.0.0', buildNumber: '42' });
    assert.equal(byEntity.download.fields.seriesId, 's1');
    assert.equal(byEntity.download.fields.status, 'completed');
    assert.equal(byEntity.download.fields.destination, undefined);
    assert.equal(byEntity.download.fields.url, undefined);
    assert.equal(byEntity.download.fields.headers, undefined);
    for (const record of records) {
      assert.deepEqual(sortedStrings(Object.keys(record)), PUBLIC_RECORD_KEYS);
      assert.equal(record.deviceId, a.deviceId);
    }

    // pull 全量分页拿到的记录与 snapshot 完全一致
    const pulled = await call(service, { path: '/pull?since=0&limit=50', token: b.token });
    assert.deepEqual(pulled.body.data.changes, records);
    assert.equal(pulled.body.data.hasMore, false);

    // 非 owner 写 download、非本人写 device：ignored 且不消耗版本
    const forbidden = await rawPush(service, b.token, b.deviceId, [
      rawOp(clock, 'download', `download:${a.deviceId}:task-2`, { seriesId: 's1', status: 'queued' }, { opId: 'e-dl-not-owner', deviceId: b.deviceId }),
      rawOp(clock, 'device', `device:${a.deviceId}`, { name: '篡改' }, { opId: 'e-dev-mismatch', deviceId: b.deviceId }),
      rawOp(clock, 'download', `download:${a.deviceId}:task-3`, { destination: 'D:/secret', url: 'https://secret' }, { opId: 'e-dl-empty', deviceId: a.deviceId }),
    ]);
    assert.equal(forbidden.body.data.results[0].status, 'ignored');
    assert.equal(forbidden.body.data.results[0].reason, 'NOT_OWNER');
    assert.equal(forbidden.body.data.results[1].status, 'ignored');
    assert.equal(forbidden.body.data.results[1].reason, 'DEVICE_MISMATCH');
    // 仅含被剥离字段的下载操作：无有效字段 → ignored NO_CHANGE，不创建记录
    assert.equal(forbidden.body.data.results[2].status, 'ignored');
    assert.equal(forbidden.body.data.results[2].reason, 'NO_CHANGE');
    assert.equal(forbidden.body.data.cursor, 7);

    // settings 不可墓碑、progress 不可墓碑
    const unsupportedTombstones = await rawPush(service, b.token, b.deviceId, [
      rawOp(clock, 'settings', 'settings:user', {}, { opId: 'e-settings-tomb', deviceId: b.deviceId, tombstone: true }),
      rawOp(clock, 'playbackProgress', 'series:s1:episode:e1', {}, { opId: 'e-prog-tomb', deviceId: b.deviceId, tombstone: true }),
    ]);
    assert.equal(unsupportedTombstones.body.data.results[0].reason, 'TOMBSTONE_NOT_SUPPORTED');
    assert.equal(unsupportedTombstones.body.data.results[1].reason, 'TOMBSTONE_NOT_SUPPORTED');
    assert.equal(unsupportedTombstones.body.data.cursor, 7);
  } finally {
    await service.close();
    removeTempDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 7. 冲突端到端：字段级合并、旧更新不覆盖、墓碑、观察删除后恢复、旧离线修改不复活
// ---------------------------------------------------------------------------

test('冲突端到端：逐字段合并（忽略过期字段）、墓碑胜过删除前离线修改、观察删除后才可恢复、旧基线不复活', async () => {
  const clock = createClock();
  const { service, dir } = createService(clock);
  try {
    const a = await registerRaw(service, clock, { deviceName: 'A' });
    const b = await registerRaw(service, clock, { deviceName: 'B' });
    const t0 = clock.now();
    const pushA = (ops) => rawPush(service, a.token, a.deviceId, ops);
    const pushB = (ops) => rawPush(service, b.token, b.deviceId, ops);

    // A 以 t0 创建 {favorite:true,title:'A 标题'}
    let res = await pushA([rawOp(clock, 'library', 'library:s', { favorite: true, title: 'A 标题' }, { opId: 'm1', deviceId: a.deviceId, updatedAt: t0 })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    assert.equal(res.body.data.results[0].dataVersion, 1);

    // B 的旧时间更新（t0-1000）标题：全字段过期 → ignored STALE_FIELDS，不消耗版本
    res = await pushB([rawOp(clock, 'library', 'library:s', { title: 'B 旧标题' }, { opId: 'm2', deviceId: b.deviceId, updatedAt: t0 - 1000 })]);
    assert.equal(res.body.data.results[0].status, 'ignored');
    assert.equal(res.body.data.results[0].reason, 'STALE_FIELDS');
    assert.equal(res.body.data.results[0].dataVersion, 1);
    assert.equal(res.body.data.cursor, 1);

    // B 以更新时间 t0+1000 更新标题：胜出并分配版本 2
    res = await pushB([rawOp(clock, 'library', 'library:s', { title: 'B 新标题' }, { opId: 'm3', deviceId: b.deviceId, updatedAt: t0 + 1000 })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    assert.equal(res.body.data.results[0].dataVersion, 2);
    assert.equal(res.body.data.cursor, 2);

    // A 以中间时间 t0+500 写 {favorite:false,title:'A 中间'}, 且基线基于 v1（非因果后继）：
    // title 字段过期（< t0+1000）被忽略；favorite 字段（元数据 t0）胜出 → 部分应用，版本 3。
    res = await pushA([rawOp(clock, 'library', 'library:s', { favorite: false, title: 'A 中间' }, { opId: 'm4', deviceId: a.deviceId, updatedAt: t0 + 500, baseVersion: 1 })]);
    const partial = res.body.data.results[0];
    assert.equal(partial.status, 'applied');
    assert.equal(partial.reason, 'MERGED');
    assert.equal(partial.dataVersion, 3);
    assert.deepEqual(partial.ignoredFields, ['title']);
    let rec = (await call(service, { path: '/snapshot', token: a.token })).body.data.records.find((r) => r.entityId === 'library:s');
    assert.deepEqual(rec.fields, { favorite: false, title: 'B 新标题' });
    assert.equal(rec.dataVersion, 3);

    // B 以墓碑（baseVersion=3 因果后继）删除：版本 4，deletedAt=服务端 now
    clock.advance(2000);
    const deletedAt = clock.now();
    res = await pushB([rawOp(clock, 'library', 'library:s', {}, { opId: 'm5', deviceId: b.deviceId, tombstone: true, baseVersion: 3, updatedAt: clock.now() })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    assert.equal(res.body.data.results[0].reason, 'TOMBSTONED');
    assert.equal(res.body.data.results[0].dataVersion, 4);
    rec = (await call(service, { path: '/snapshot', token: a.token })).body.data.records.find((r) => r.entityId === 'library:s');
    assert.equal(rec.tombstone, true);
    assert.equal(rec.deletedAt, deletedAt);
    assert.equal(rec.fields.title, 'B 新标题');

    // A 离线修改（基于删除前版本 baseVersion 3，更新时间更晚）：被墓碑挡住，不复活
    res = await pushA([rawOp(clock, 'library', 'library:s', { favorite: true, title: 'A 离线修改' }, { opId: 'm6', deviceId: a.deviceId, baseVersion: 3, updatedAt: deletedAt + 10_000 })]);
    assert.equal(res.body.data.results[0].status, 'ignored');
    assert.equal(res.body.data.results[0].reason, 'TOMBSTONED');
    assert.equal(res.body.data.results[0].dataVersion, 4);
    assert.equal(res.body.data.cursor, 4);

    // 对墓碑再次删除：ALREADY_TOMBSTONED
    res = await pushA([rawOp(clock, 'library', 'library:s', {}, { opId: 'm7', deviceId: a.deviceId, tombstone: true, baseVersion: 4, updatedAt: deletedAt + 11_000 })]);
    assert.equal(res.body.data.results[0].status, 'ignored');
    assert.equal(res.body.data.results[0].reason, 'ALREADY_TOMBSTONED');

    // A 基于删除前版本（baseVersion 2 < 删除版本 4）尝试重新添加：仍不复活
    res = await pushA([rawOp(clock, 'library', 'library:s', { favorite: true, title: '旧基线再添加' }, { opId: 'm8', deviceId: a.deviceId, baseVersion: 2, updatedAt: deletedAt + 12_000 })]);
    assert.equal(res.body.data.results[0].status, 'ignored');
    assert.equal(res.body.data.results[0].reason, 'TOMBSTONED');

    // B 已观察删除（baseVersion=4 >= 删除版本 4）显式重新添加：RESTORED → 版本 5，记录无 deletedAt
    res = await pushB([rawOp(clock, 'library', 'library:s', { favorite: true, title: 'B 回归' }, { opId: 'm9', deviceId: b.deviceId, baseVersion: 4, updatedAt: deletedAt + 13_000 })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    assert.equal(res.body.data.results[0].reason, 'RESTORED');
    assert.equal(res.body.data.results[0].dataVersion, 5);
    rec = (await call(service, { path: '/snapshot', token: a.token })).body.data.records.find((r) => r.entityId === 'library:s');
    assert.equal(rec.tombstone, false);
    assert.equal(Object.prototype.hasOwnProperty.call(rec, 'deletedAt'), false);
    assert.deepEqual(rec.fields, { favorite: true, title: 'B 回归' });

    // watch：清除写新代际；旧代际离线“已看”不复活；更高代际重新观看为新记录
    res = await pushA([rawOp(clock, 'watch', 'watch:w1:e1', { watched: true, generation: 1 }, { opId: 'w1', deviceId: a.deviceId })]);
    assert.equal(res.body.data.results[0].reason, 'WATCHED');
    const watchV1 = res.body.data.results[0].dataVersion;
    res = await pushB([rawOp(clock, 'watch', 'watch:w1:e1', {}, { opId: 'w2', deviceId: b.deviceId, tombstone: true, fields: { generation: 2 }, baseVersion: watchV1 })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    assert.equal(res.body.data.results[0].reason, 'CLEARED');
    const watchCleared = (await call(service, { path: '/snapshot', token: a.token })).body.data.records.find((r) => r.entityId === 'watch:w1:e1');
    assert.equal(watchCleared.tombstone, true);
    assert.equal(watchCleared.fields.generation, 2);
    // 删除前代际（generation 1 < 当前清除代际 2）的离线“已看”：STALE_GENERATION，不复活
    res = await pushA([rawOp(clock, 'watch', 'watch:w1:e1', { generation: 1, watched: true }, { opId: 'w3', deviceId: a.deviceId, baseVersion: watchV1 })]);
    assert.equal(res.body.data.results[0].status, 'ignored');
    assert.equal(res.body.data.results[0].reason, 'STALE_GENERATION');
    // 同代际（generation 2，未高于清除代际）的观看意图不足以重新观看：CLEARED_IN_GENERATION
    res = await pushA([rawOp(clock, 'watch', 'watch:w1:e1', { generation: 2, watched: true }, { opId: 'w3b', deviceId: a.deviceId, baseVersion: watchV1 })]);
    assert.equal(res.body.data.results[0].status, 'ignored');
    assert.equal(res.body.data.results[0].reason, 'CLEARED_IN_GENERATION');
    // 重新观看必须声明更高代际（generation 3）
    res = await pushA([rawOp(clock, 'watch', 'watch:w1:e1', { generation: 3, watched: true }, { opId: 'w4', deviceId: a.deviceId, baseVersion: watchCleared.dataVersion + 1 })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    assert.equal(res.body.data.results[0].reason, 'REWATCHED');
    const watchRewatched = (await call(service, { path: '/snapshot', token: a.token })).body.data.records.find((r) => r.entityId === 'watch:w1:e1');
    assert.equal(watchRewatched.tombstone, false);
    assert.equal(watchRewatched.fields.generation, 3);
    assert.equal(watchRewatched.fields.watched, true);

    // playbackProgress：reset 新代际覆盖 completed；同代际 seek 胜 sample；completed 优先
    const progressId = 'series:pg:episode:e2';
    res = await pushA([rawOp(clock, 'playbackProgress', progressId, { vid: 'e2', vidIndex: 0, positionSec: 300, durationSec: 600, completed: true, intent: 'sample', resetGeneration: 1 }, { opId: 'p1', deviceId: a.deviceId, updatedAt: t0 })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    // B 同代际 sample 进度更晚但 completed=false：completed 优先 → 忽略
    res = await pushB([rawOp(clock, 'playbackProgress', progressId, { vid: 'e2', positionSec: 320, completed: false, intent: 'sample', resetGeneration: 1 }, { opId: 'p2', deviceId: b.deviceId, updatedAt: t0 + 5000 })]);
    assert.equal(res.body.data.results[0].status, 'ignored');
    assert.equal(res.body.data.results[0].reason, 'COMPLETED_PRIORITY');
    // B 同代际 seek 意图：优先级高于 sample → WON_INTENT，整记录覆盖
    res = await pushB([rawOp(clock, 'playbackProgress', progressId, { vid: 'e2', positionSec: 410, completed: false, intent: 'seek', resetGeneration: 1 }, { opId: 'p3', deviceId: b.deviceId, updatedAt: t0 + 6000 })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    assert.equal(res.body.data.results[0].reason, 'WON_INTENT');
    let prog = (await call(service, { path: '/snapshot', token: a.token })).body.data.records.find((r) => r.entityId === progressId);
    assert.equal(prog.fields.positionSec, 410);
    assert.equal(prog.fields.completed, false);
    assert.equal(prog.fields.resetGeneration, 1);
    // A 以 reset 提升代际：新代际覆盖（位置归 0、completed 强制 false）
    res = await pushA([rawOp(clock, 'playbackProgress', progressId, { vid: 'e2', positionSec: 500, completed: true, intent: 'reset', resetGeneration: 2 }, { opId: 'p4', deviceId: a.deviceId, updatedAt: t0 + 100 })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    assert.equal(res.body.data.results[0].reason, 'NEW_GENERATION');
    prog = (await call(service, { path: '/snapshot', token: a.token })).body.data.records.find((r) => r.entityId === progressId);
    assert.equal(prog.fields.resetGeneration, 2);
    assert.equal(prog.fields.positionSec, 0);
    assert.equal(prog.fields.completed, false);
    // B 旧代际写入：忽略 STALE_GENERATION
    res = await pushB([rawOp(clock, 'playbackProgress', progressId, { vid: 'e2', positionSec: 550, completed: true, intent: 'sample', resetGeneration: 1 }, { opId: 'p5', deviceId: b.deviceId, updatedAt: t0 + 99_000 })]);
    assert.equal(res.body.data.results[0].status, 'ignored');
    assert.equal(res.body.data.results[0].reason, 'STALE_GENERATION');

    // resumePointer：独立 LWW（非因果按总排序）；清除墓碑；观察删除后恢复
    res = await pushA([rawOp(clock, 'resumePointer', 'series:rp:resume', { vid: 'e1', vidIndex: 0, positionSec: 100 }, { opId: 'r1', deviceId: a.deviceId, updatedAt: t0 })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    const rpV1 = res.body.data.results[0].dataVersion;
    res = await pushB([rawOp(clock, 'resumePointer', 'series:rp:resume', { vid: 'e2', positionSec: 200 }, { opId: 'r2', deviceId: b.deviceId, updatedAt: t0 - 100 })]);
    assert.equal(res.body.data.results[0].status, 'ignored');
    assert.equal(res.body.data.results[0].reason, 'STALE_OPERATION');
    res = await pushB([rawOp(clock, 'resumePointer', 'series:rp:resume', { vid: 'e2', positionSec: 200 }, { opId: 'r3', deviceId: b.deviceId, updatedAt: t0 + 1000 })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    const rpV2 = res.body.data.results[0].dataVersion;
    let rp = (await call(service, { path: '/snapshot', token: a.token })).body.data.records.find((r) => r.entityId === 'series:rp:resume');
    assert.deepEqual(rp.fields, { vid: 'e2', vidIndex: 0, positionSec: 200 });
    // 清除墓碑
    res = await pushA([rawOp(clock, 'resumePointer', 'series:rp:resume', {}, { opId: 'r4', deviceId: a.deviceId, tombstone: true, baseVersion: rpV2, updatedAt: t0 + 2000 })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    assert.equal(res.body.data.results[0].reason, 'DELETED');
    const rpDeletedV = res.body.data.results[0].dataVersion;
    // 删除前基线的恢复被拒
    res = await pushB([rawOp(clock, 'resumePointer', 'series:rp:resume', { vid: 'e3', positionSec: 10 }, { opId: 'r5', deviceId: b.deviceId, baseVersion: rpV2, updatedAt: t0 + 9000 })]);
    assert.equal(res.body.data.results[0].status, 'ignored');
    assert.equal(res.body.data.results[0].reason, 'TOMBSTONED');
    // 观察删除（baseVersion >= 删除版本）后恢复
    res = await pushA([rawOp(clock, 'resumePointer', 'series:rp:resume', { vid: 'e3', positionSec: 10 }, { opId: 'r6', deviceId: a.deviceId, baseVersion: rpDeletedV, updatedAt: t0 + 10_000 })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    assert.equal(res.body.data.results[0].reason, 'RESTORED');
    rp = (await call(service, { path: '/snapshot', token: a.token })).body.data.records.find((r) => r.entityId === 'series:rp:resume');
    assert.equal(rp.tombstone, false);
    assert.deepEqual(rp.fields, { vid: 'e3', vidIndex: 0, positionSec: 10 });

    // settings：并发逐字段合并（整记录不被 LWW 覆盖）；第二个只写未知/设备本地字段 → NO_SYNCABLE_FIELDS
    res = await pushA([rawOp(clock, 'settings', 'settings:user', { locale: 'zh-CN', playback: { volume: 0.8 } }, { opId: 's1', deviceId: a.deviceId, updatedAt: t0 })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    res = await pushB([rawOp(clock, 'settings', 'settings:user', { theme: 'dark', playback: { autoNext: false } }, { opId: 's2', deviceId: b.deviceId, updatedAt: t0 + 10 })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    const settingsRec = (await call(service, { path: '/snapshot', token: a.token })).body.data.records.find((r) => r.entityId === 'settings:user');
    assert.deepEqual(settingsRec.fields, { locale: 'zh-CN', 'playback.volume': 0.8, theme: 'dark', 'playback.autoNext': false });
    const settingsVersion = settingsRec.dataVersion;
    res = await pushB([rawOp(clock, 'settings', 'settings:user', { proxy: 'http://127.0.0.1:1', zoomFactor: 2 }, { opId: 's3', deviceId: b.deviceId, updatedAt: t0 + 99_999 })]);
    assert.equal(res.body.data.results[0].status, 'ignored');
    assert.equal(res.body.data.results[0].reason, 'NO_SYNCABLE_FIELDS');
    assert.equal(res.body.data.cursor, settingsVersion);
  } finally {
    await service.close();
    removeTempDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 8. 墓碑 GC 双条件（保留期 + 全部活跃设备确认）
// ---------------------------------------------------------------------------

test('墓碑 GC 双条件：保留期未到不回收；有未确认的活跃设备（即使长期未上线）不回收；全部确认后才回收并推进压缩水位；旧游标 409', async () => {
  const clock = createClock();
  const RETENTION = 100 * DAY;
  const { service, dir } = createService(clock, { tombstoneRetentionMs: RETENTION, activeWindowMs: 1 * DAY });
  try {
    const a = await registerRaw(service, clock, { deviceName: 'A' });
    const b = await registerRaw(service, clock, { deviceName: 'B' });
    const t0 = clock.now();
    // A：创建 r1 → 删除 r1（墓碑 v2，deletedAt=t0）→ 创建 r2（v3）
    let res = await rawPush(service, a.token, a.deviceId, [
      rawOp(clock, 'library', 'library:r1', { favorite: true, title: 'r1' }, { opId: 'g1', deviceId: a.deviceId }),
      rawOp(clock, 'library', 'library:r1', {}, { opId: 'g2', deviceId: a.deviceId, tombstone: true, baseVersion: 1 }),
      rawOp(clock, 'library', 'library:r2', { favorite: true }, { opId: 'g3', deviceId: a.deviceId }),
    ]);
    assert.deepEqual(res.body.data.results.map((r) => r.dataVersion), [1, 2, 3]);
    assert.equal(res.body.data.cursor, 3);
    // A、B 都确认到 3（确认条件已满足，仅差保留期）
    let hb = await rawHeartbeat(service, a.token, a.deviceId, 3);
    assert.deepEqual(hb.body.data, { cursor: 3, tombstonesReclaimed: 0, compactionFloor: 0 });
    hb = await rawHeartbeat(service, b.token, b.deviceId, 3);
    assert.deepEqual(hb.body.data, { cursor: 3, tombstonesReclaimed: 0, compactionFloor: 0 });

    // (1) 保留期未到：即便所有活跃设备都已确认也不回收
    clock.advance(RETENTION - 1);
    hb = await rawHeartbeat(service, a.token, a.deviceId, 3);
    assert.equal(hb.body.data.tombstonesReclaimed, 0, '保留期未到不得回收');
    assert.equal(hb.body.data.compactionFloor, 0);

    // (2) 新增 r2 墓碑(v4) 与 r4(v5) 后：r1 的保留期恰好届满 → 只回收 r1；刚删除的 r2 不回收
    res = await rawPush(service, a.token, a.deviceId, [
      rawOp(clock, 'library', 'library:r2', {}, { opId: 'g4', deviceId: a.deviceId, tombstone: true, baseVersion: 3 }),
      rawOp(clock, 'library', 'library:r4', { favorite: true }, { opId: 'g5', deviceId: a.deviceId }),
    ]);
    assert.deepEqual(res.body.data.results.map((r) => r.dataVersion), [4, 5]);
    clock.advance(1); // now = t0 + RETENTION：r1 满 100 天；r2 的 deletedAt = t0 + RETENTION
    hb = await rawHeartbeat(service, a.token, a.deviceId, 5);
    assert.deepEqual(hb.body.data, { cursor: 5, tombstonesReclaimed: 1, compactionFloor: 3 });
    const onDiskA = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    assert.equal(onDiskA.records['library:r1'], undefined, 'r1 墓碑已回收');
    assert.equal(onDiskA.records['library:r2'].tombstone, true, 'r2 墓碑未到保留期不得回收');
    assert.equal(onDiskA.compactionFloor, 3);
    // 仅 r1（v2 → 水位 3）被回收：pull since=3 仍可取到 r2 墓碑(v4) 与 r4(v5)
    const afterR1 = await call(service, { path: '/pull?since=3', token: b.token });
    assert.deepEqual(
      afterR1.body.data.changes.map((rec) => `${rec.entityId}@${rec.dataVersion}${rec.tombstone ? ':tomb' : ''}`),
      ['library:r2@4:tomb', 'library:r4@5'],
    );

    // (3) B 的确认游标仍是 3 < r2 墓碑版本 4：即使保留期早已届满、且 B 长期未上线（超过 activeWindowMs=1 天），
    //     未撤销的 B 仍是活跃设备，不得跳过其确认（也不得按 lastSeenAt 静默移除设备）
    clock.advance(10 * 365 * DAY);
    hb = await rawHeartbeat(service, a.token, a.deviceId, 5);
    assert.equal(hb.body.data.tombstonesReclaimed, 0, '未确认墓碑版本的活跃设备阻止回收');
    assert.equal(hb.body.data.compactionFloor, 3);
    // 小于墓碑版本的确认（3 < 4）仍不满足
    hb = await rawHeartbeat(service, b.token, b.deviceId, 3);
    assert.equal(hb.body.data.tombstonesReclaimed, 0);
    // B 确认到 4（= 墓碑版本）：全部活跃设备 ackCursor >= 4 → 回收 r2，compactionFloor = 4+1 = 5
    hb = await rawHeartbeat(service, b.token, b.deviceId, 4);
    assert.deepEqual(hb.body.data, { cursor: 5, tombstonesReclaimed: 1, compactionFloor: 5 });

    // 压缩水位 5：since < 5 的 pull 均 409 CURSOR_EXPIRED(snapshotRequired)；since >= 5 正常
    for (const since of [0, 1, 2, 3, 4]) {
      const expired = await call(service, { path: `/pull?since=${since}`, token: a.token });
      assertError(expired, 409, 'CURSOR_EXPIRED');
      assert.equal(expired.body.error.details.snapshotRequired, true);
      assert.equal(expired.body.error.details.compactionFloor, 5);
    }
    const okPull = await call(service, { path: '/pull?since=5', token: b.token });
    assert.equal(okPull.status, 200);
    assert.deepEqual(okPull.body.data.changes, []);
    assert.equal(okPull.body.data.cursor, 5);

    // 快照：r1、r2 墓碑均已回收，只剩 r4
    const snap = await call(service, { path: '/snapshot', token: b.token });
    assert.equal(snap.body.data.cursor, 5);
    assert.deepEqual(snap.body.data.records.map((rec) => rec.entityId), ['library:r4']);
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    assert.deepEqual(Object.keys(onDisk.records), ['library:r4']);
    assert.equal(onDisk.compactionFloor, 5);

    // 旧游标 push 被拒 409（body.cursor=4 < 5）；显式旧 cursor 即使设备 ack 已到 5 也拒绝
    const staleBody = await rawPush(service, b.token, b.deviceId, [rawOp(clock, 'library', 'library:r5', { favorite: true }, { deviceId: b.deviceId })], { cursor: 4 });
    assertError(staleBody, 409, 'CURSOR_EXPIRED');
    assert.equal(staleBody.body.error.details.snapshotRequired, true);
    const staleA = await rawPush(service, a.token, a.deviceId, [rawOp(clock, 'library', 'library:r6', { favorite: true }, { deviceId: a.deviceId })], { cursor: 1 });
    assertError(staleA, 409, 'CURSOR_EXPIRED');
    // 被拒的 r5/r6 未创建，cursor 未变
    assert.equal((await call(service, { path: '/health' })).body.data.cursor, 5);

    // 缺省 cursor：新设备 ackCursor=0 < 5 → 先要求快照；快照后从水位 5 继续写
    const c = await registerRaw(service, clock, { deviceName: 'C' });
    assert.equal(c.response.body.data.cursor, 5, '新注册设备拿到当前游标');
    const freshPushNoCursor = await rawPush(service, c.token, c.deviceId, [rawOp(clock, 'library', 'library:r5', { favorite: true }, { deviceId: c.deviceId })]);
    assertError(freshPushNoCursor, 409, 'CURSOR_EXPIRED');
    const cSnap = await call(service, { path: '/snapshot', token: c.token });
    assert.deepEqual(cSnap.body.data.records.map((rec) => rec.entityId), ['library:r4']);
    const cPush = await rawPush(service, c.token, c.deviceId, [rawOp(clock, 'library', 'library:r5', { favorite: true }, { deviceId: c.deviceId })], { cursor: 5 });
    assert.equal(cPush.status, 200);
    assert.equal(cPush.body.data.results[0].status, 'applied');
    assert.equal(cPush.body.data.results[0].dataVersion, 6);
    const bPull = await call(service, { path: '/pull?since=5', token: b.token });
    assert.deepEqual(bPull.body.data.changes.map((rec) => rec.entityId), ['library:r5']);
    assert.equal(bPull.body.data.changes[0].dataVersion, 6);
  } finally {
    await service.close();
    removeTempDir(dir);
  }
});

test('墓碑 GC：保留期从服务端确认删除时刻（而非客户端 updatedAt）起算；被撤销设备不计活跃；push 也会触发回收', async () => {
  const clock = createClock();
  const RETENTION = 30 * DAY;
  const { service, dir } = createService(clock, { tombstoneRetentionMs: RETENTION });
  try {
    const a = await registerRaw(service, clock, { deviceName: 'A' });
    const b = await registerRaw(service, clock, { deviceName: 'B' });
    const t0 = clock.now();
    // 墓碑操作的 updatedAt 故意写成很久以前：deletedAt 仍为服务端确认时刻 t0
    const create = await rawPush(service, a.token, a.deviceId, [
      rawOp(clock, 'library', 'library:g1', { favorite: true }, { opId: 'g1c', deviceId: a.deviceId }),
      rawOp(clock, 'library', 'library:g1', {}, { opId: 'g1d', deviceId: a.deviceId, tombstone: true, baseVersion: 1, updatedAt: t0 - 200 * DAY }),
      rawOp(clock, 'library', 'library:g2', { favorite: true }, { opId: 'g2c', deviceId: a.deviceId }),
      rawOp(clock, 'library', 'library:g2', {}, { opId: 'g2d', deviceId: a.deviceId, tombstone: true, baseVersion: 3 }),
      rawOp(clock, 'library', 'library:g3', { favorite: true }, { opId: 'g3c', deviceId: a.deviceId }),
    ]);
    assert.deepEqual(create.body.data.results.map((r) => `${r.status}:${r.dataVersion}`), ['applied:1', 'applied:2', 'applied:3', 'applied:4', 'applied:5']);
    assert.equal((await rawHeartbeat(service, a.token, a.deviceId, 5)).body.data.tombstonesReclaimed, 0);
    assert.equal((await rawHeartbeat(service, b.token, b.deviceId, 5)).body.data.tombstonesReclaimed, 0);

    // 29 天：未到保留期（若按客户端 updatedAt=t0-200 天计算则早已过期）→ 不回收
    clock.advance(RETENTION - 1);
    let hb = await rawHeartbeat(service, a.token, a.deviceId, 5);
    assert.equal(hb.body.data.tombstonesReclaimed, 0, '保留期必须从服务端 deletedAt 起算');

    // 过期 1ms：两台设备都已确认到 5 → g1、g2 两个墓碑一起回收，compactionFloor = max(2,4)+1 = 5
    clock.advance(1);
    hb = await rawHeartbeat(service, a.token, a.deviceId, 5);
    assert.deepEqual(hb.body.data, { cursor: 5, tombstonesReclaimed: 2, compactionFloor: 5 });
    const snap = await call(service, { path: '/snapshot', token: a.token });
    assert.deepEqual(snap.body.data.records.map((r) => r.entityId), ['library:g3']);
    // since=4 < 5 → 409；since=5 → 正常
    assertError(await call(service, { path: '/pull?since=4', token: a.token }), 409, 'CURSOR_EXPIRED');
    assert.equal((await call(service, { path: '/pull?since=5', token: a.token })).status, 200);

    // 被撤销的设备不再计入活跃：B 未确认（新设备 ack=0）但被撤销 → A 单方确认即可回收
    const b2 = await registerRaw(service, clock, { deviceName: 'B2' });
    clock.advance(1000);
    const created2 = await rawPush(service, a.token, a.deviceId, [
      rawOp(clock, 'library', 'library:h1', { favorite: true }, { opId: 'h1c', deviceId: a.deviceId }),
      rawOp(clock, 'library', 'library:h1', {}, { opId: 'h1d', deviceId: a.deviceId, tombstone: true, baseVersion: 1 }),
      rawOp(clock, 'library', 'library:h2', { favorite: true }, { opId: 'h2c', deviceId: a.deviceId }),
      rawOp(clock, 'library', 'library:h2', {}, { opId: 'h2d', deviceId: a.deviceId, tombstone: true, baseVersion: 2 }),
    ], { cursor: 5 });
    assert.deepEqual(created2.body.data.results.map((r) => `${r.status}:${r.dataVersion}`), ['applied:6', 'applied:7', 'applied:8', 'applied:9']);
    clock.advance(RETENTION);
    // B2 未确认 → A 确认到 9 也不能回收 h1/h2
    hb = await rawHeartbeat(service, a.token, a.deviceId, 9);
    assert.equal(hb.body.data.tombstonesReclaimed, 0);
    // 撤销 B2（未确认的那台）
    const revoked = await call(service, { method: 'POST', path: '/devices/revoke', token: a.token, body: { deviceId: b2.deviceId } });
    assert.equal(revoked.status, 200);
    assertError(await rawHeartbeat(service, b2.token, b2.deviceId, 9), 403, 'PERMISSION_DENIED');
    // 现在活跃设备只剩 A（及从未确认但 ack=0 的 B）：B 仍未确认，所以先撤销 B 再验证
    const revokedOldB = await call(service, { method: 'POST', path: '/devices/revoke', token: a.token, body: { deviceId: b.deviceId } });
    assert.equal(revokedOldB.status, 200);
    hb = await rawHeartbeat(service, a.token, a.deviceId, 9);
    assert.deepEqual(hb.body.data, { cursor: 10, tombstonesReclaimed: 2, compactionFloor: 10 });
    const snap2 = await call(service, { path: '/snapshot', token: a.token });
    assert.deepEqual(snap2.body.data.records.map((r) => r.entityId), ['library:g3']);

    // push 也会触发回收：A 创建 h3(v11) 并删除(v12)；下一次带 cursor 的 push（即使 ops 为空）确认后回收
    clock.advance(1000);
    let res = await rawPush(service, a.token, a.deviceId, [
      rawOp(clock, 'library', 'library:h3', { favorite: true }, { opId: 'h3c', deviceId: a.deviceId }),
      rawOp(clock, 'library', 'library:h3', {}, { opId: 'h3d', deviceId: a.deviceId, tombstone: true, baseVersion: 1 }),
    ], { cursor: 10 });
    assert.equal(res.body.data.cursor, 12);
    assert.equal(res.body.data.results[1].status, 'applied');
    clock.advance(RETENTION);
    res = await rawPush(service, a.token, a.deviceId, [], { cursor: 12 });
    assert.equal(res.status, 200);
    // 写后回收已执行：h3 墓碑消失，compactionFloor=13 → cursor=13
    assert.equal(res.body.data.cursor, 13);
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    assert.equal(onDisk.compactionFloor, 13);
    assert.equal(onDisk.records['library:h3'], undefined);
    const finalSnap = await call(service, { path: '/snapshot', token: a.token });
    assert.deepEqual(finalSnap.body.data.records.map((r) => r.entityId), ['library:g3']);
    assert.equal(finalSnap.body.data.cursor, 13);
    assertError(await call(service, { path: '/pull?since=12', token: a.token }), 409, 'CURSOR_EXPIRED');
    const finalHb = await rawHeartbeat(service, a.token, a.deviceId, 13);
    assert.deepEqual(finalHb.body.data, { cursor: 13, tombstonesReclaimed: 0, compactionFloor: 13 });
  } finally {
    await service.close();
    removeTempDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 9. 心跳与设备管理
// ---------------------------------------------------------------------------

test('heartbeat 更新 lastSeenAt/ackCursor（夹到服务端游标）；/devices 列表；/devices/revoke 鉴权与撤销后 403', async () => {
  const clock = createClock();
  const { service, dir } = createService(clock);
  try {
    const a = await registerRaw(service, clock, { deviceName: 'A' });
    const b = await registerRaw(service, clock, { deviceName: 'B' });
    // 未配置 setupKey：撤销必须携带有效未撤销设备令牌
    assertError(await call(service, { method: 'POST', path: '/devices/revoke', body: { deviceId: b.deviceId } }), 401, 'AUTH_REQUIRED');
    assertError(await call(service, { method: 'POST', path: '/devices/revoke', token: 'f'.repeat(64), body: { deviceId: b.deviceId } }), 401, 'AUTH_REQUIRED');
    assertError(await call(service, { method: 'POST', path: '/devices/revoke', token: a.token, body: {} }), 400, 'VALIDATION_ERROR');
    assertError(await call(service, { method: 'POST', path: '/devices/revoke', token: a.token, body: { deviceId: 'no-such-device' } }), 404, 'NOT_FOUND');

    await rawPush(service, a.token, a.deviceId, [
      rawOp(clock, 'library', 'library:d1', { favorite: true }, { deviceId: a.deviceId }),
      rawOp(clock, 'library', 'library:d2', { favorite: true }, { deviceId: a.deviceId }),
      rawOp(clock, 'library', 'library:d3', { favorite: true }, { deviceId: a.deviceId }),
    ]);
    // B 心跳确认到 2，同时上报 appVersion
    clock.advance(5000);
    let hb = await rawHeartbeat(service, b.token, b.deviceId, 2, { appVersion: '1.2.3' });
    assert.deepEqual(hb.body.data, { cursor: 3, tombstonesReclaimed: 0, compactionFloor: 0 });
    let devices = (await call(service, { path: '/devices', token: a.token })).body.data.devices;
    let devA = devices.find((d) => d.deviceId === a.deviceId);
    let devB = devices.find((d) => d.deviceId === b.deviceId);
    assert.equal(devA.ackCursor, 0);
    assert.equal(devA.lastSeenAt, T0);
    assert.equal(devB.ackCursor, 2);
    assert.equal(devB.lastSeenAt, clock.now());
    assert.equal(devB.appVersion, '1.2.3');
    assert.equal(devB.revokedAt, null);
    assert.deepEqual(Object.keys(devB).sort(), ['ackCursor', 'appVersion', 'createdAt', 'deviceId', 'lastSeenAt', 'name', 'platform', 'revokedAt']);
    // 字符串数字形式的 cursor 也接受；超过服务端游标被夹到 3；ackCursor 取 max(旧, 新)
    hb = await rawHeartbeat(service, b.token, b.deviceId, '999');
    assert.equal(hb.status, 200);
    devices = (await call(service, { path: '/devices', token: a.token })).body.data.devices;
    assert.equal(devices.find((d) => d.deviceId === b.deviceId).ackCursor, 3);
    hb = await rawHeartbeat(service, b.token, b.deviceId, 1);
    assert.equal(hb.status, 200);
    devices = (await call(service, { path: '/devices', token: a.token })).body.data.devices;
    assert.equal(devices.find((d) => d.deviceId === b.deviceId).ackCursor, 3, 'ackCursor 不得回退');
    // 设备上报空字符串 appVersion 不改写旧值
    await rawHeartbeat(service, b.token, b.deviceId, 3, { appVersion: '   ' });
    devices = (await call(service, { path: '/devices', token: a.token })).body.data.devices;
    assert.equal(devices.find((d) => d.deviceId === b.deviceId).appVersion, '1.2.3');

    // A 撤销 B
    const revoked = await call(service, { method: 'POST', path: '/devices/revoke', token: a.token, body: { deviceId: b.deviceId } });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.data.revoked, true);
    assert.equal(revoked.body.data.device.revokedAt, clock.now());
    assert.equal(revoked.body.data.cursor, 3);
    devices = (await call(service, { path: '/devices', token: a.token })).body.data.devices;
    assert.equal(devices.find((d) => d.deviceId === b.deviceId).revokedAt, clock.now());
    // B 的所有端点立即 403
    assertError(await rawPush(service, b.token, b.deviceId, []), 403, 'PERMISSION_DENIED');
    assertError(await call(service, { path: '/pull?since=0', token: b.token }), 403, 'PERMISSION_DENIED');
    assertError(await call(service, { path: '/snapshot', token: b.token }), 403, 'PERMISSION_DENIED');
    assertError(await rawHeartbeat(service, b.token, b.deviceId, 3), 403, 'PERMISSION_DENIED');
    assertError(await call(service, { path: '/devices', token: b.token }), 403, 'PERMISSION_DENIED');
    // 被撤销的令牌不能用于撤销其他设备
    assertError(await call(service, { method: 'POST', path: '/devices/revoke', token: b.token, body: { deviceId: a.deviceId } }), 403, 'PERMISSION_DENIED');
    // A 仍然可用
    assert.equal((await call(service, { path: '/devices', token: a.token })).status, 200);
    // /devices 方法限制
    assertError(await call(service, { method: 'POST', path: '/devices', token: a.token }), 405, 'VALIDATION_ERROR');
  } finally {
    await service.close();
    removeTempDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 10. 双设备客户端端到端：注册、合并、过期操作、收敛
// ---------------------------------------------------------------------------

test('双设备客户端端到端：注册→推送→拉取→字段合并→过期字段忽略→旧游标被 snapshot 覆盖；已确认队列出队', async () => {
  const clock = createClock();
  const { service, dir } = createService(clock);
  try {
    const a = makeClient(service, { clock: clock.now, deviceName: 'A' });
    const b = makeClient(service, { clock: clock.now, deviceName: 'B' });

    let r = await a.client.syncOnce();
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.data.cursor, 0);
    assert.equal((await a.client.state()).registered, true);
    r = await b.client.syncOnce();
    assert.equal(r.ok, true);
    const aId = (await a.client.state()).deviceId;
    const bId = (await b.client.state()).deviceId;
    assert.match(aId, UUID_RE);
    assert.match(bId, UUID_RE);
    assert.notEqual(aId, bId);
    assert.equal((await a.client.state()).hasToken, true);
    const aStateSummary = await a.client.state();
    assert.equal(Object.prototype.hasOwnProperty.call(aStateSummary, 'token'), false, 'state() 摘要不得暴露令牌');
    assert.equal(/"token"\s*:/.test(JSON.stringify(aStateSummary)), false);

    // A 创建 library:s1（t0）
    const t0 = clock.now();
    const enqA = await a.client.enqueue({ entity: 'library', entityId: 'library:s1', fields: { favorite: true, title: 'A 标题' } });
    assert.equal(enqA.ok, true);
    r = await a.client.syncOnce();
    assert.equal(r.ok, true);
    assert.equal(r.data.cursor, 1);
    assert.equal(r.data.pendingCount, 0);
    assert.equal(r.data.applied.length, 1);
    assert.equal(r.data.applied[0].entityId, 'library:s1');
    assert.deepEqual(r.data.applied[0].fields, { favorite: true, title: 'A 标题' });
    assert.equal(r.data.applied[0].dataVersion, 1);

    // B 拉取到 s1
    r = await b.client.syncOnce();
    assert.equal(r.ok, true);
    assert.equal(r.data.cursor, 1);
    assert.equal(r.data.applied.length, 1);
    assert.equal(r.data.applied[0].deviceId, aId);

    // B 在 t0+1000 修改 {favorite:false, title:'B 标题'}（基于 v1）
    clock.advance(1000);
    assert.equal((await b.client.enqueue({ entity: 'library', entityId: 'library:s1', fields: { favorite: false, title: 'B 标题' }, baseVersion: 1 })).ok, true);
    r = await b.client.syncOnce();
    assert.equal(r.ok, true);
    assert.equal(r.data.cursor, 2);
    assert.equal(r.data.applied.length, 1);
    assert.equal(r.data.applied[0].dataVersion, 2);
    assert.deepEqual(r.data.applied[0].fields, { favorite: false, title: 'B 标题' });
    assert.equal(r.data.applied[0].deviceId, bId);

    // A 拉取到合并结果
    r = await a.client.syncOnce();
    assert.equal(r.ok, true);
    assert.equal(r.data.cursor, 2);
    assert.equal(r.data.applied.length, 1);
    assert.deepEqual(r.data.applied[0].fields, { favorite: false, title: 'B 标题' });

    // A 用较旧时间（t0+500）覆盖 title：字段级过期被忽略；pending 出队（ignored 不算失败、不进死信）
    assert.equal((await a.client.enqueue({ entity: 'library', entityId: 'library:s1', fields: { title: 'A 旧标题' }, baseVersion: 1, updatedAt: t0 + 500 })).ok, true);
    r = await a.client.syncOnce();
    assert.equal(r.ok, true);
    assert.equal(r.data.cursor, 2);
    assert.equal(r.data.pendingCount, 0);
    assert.equal(r.data.retryable, false);
    assert.equal(r.data.deadLetters, undefined);
    const snap = (await a.client.pullSnapshot()).data.records.find((rec) => rec.entityId === 'library:s1');
    assert.deepEqual(snap.fields, { favorite: false, title: 'B 标题' });
    assert.equal(snap.dataVersion, 2);
    assert.equal((await a.client.state()).deadLetterCount, 0);

    // A 在 t0+2000 仅修改 favorite（较新的字段写入）→ 版本 3，title 保持 B 的
    clock.advance(1000);
    await a.client.enqueue({ entity: 'library', entityId: 'library:s1', fields: { favorite: true }, baseVersion: 2 });
    r = await a.client.syncOnce();
    assert.equal(r.ok, true);
    assert.equal(r.data.cursor, 3);
    assert.equal(r.data.applied[0].dataVersion, 3);
    assert.deepEqual(r.data.applied[0].fields, { favorite: true, title: 'B 标题' });
    r = await b.client.syncOnce();
    assert.equal(r.ok, true);
    assert.equal(r.data.cursor, 3);
    assert.deepEqual(r.data.applied[0].fields, { favorite: true, title: 'B 标题' });
  } finally {
    await service.close();
    removeTempDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 11. 过期游标 → 快照 → 重基离线队列（墓碑已 GC 压缩：旧离线修改丢弃，新实体保留）
// ---------------------------------------------------------------------------

test('全链路重基：墓碑过保留期被 GC 后，带旧队列的新设备/重装设备 push 409 → snapshot → 丢弃墓碑前离线修改、保留新建、重推成功且不复活记录', async () => {
  const clock = createClock();
  const RETENTION = 10 * DAY;
  const { service, dir } = createService(clock, { tombstoneRetentionMs: RETENTION });
  try {
    const a = await registerRaw(service, clock, { deviceName: 'A' });
    const t0 = clock.now();
    const pushed = await rawPush(service, a.token, a.deviceId, [
      rawOp(clock, 'library', 'library:s1', { favorite: true, title: '将被删除' }, { opId: 'b1', deviceId: a.deviceId }),
      rawOp(clock, 'library', 'library:s1', {}, { opId: 'b2', deviceId: a.deviceId, tombstone: true, baseVersion: 1 }),
      rawOp(clock, 'library', 'library:s3', { favorite: true, title: '保留' }, { opId: 'b3', deviceId: a.deviceId }),
    ]);
    assert.deepEqual(pushed.body.data.results.map((x) => x.status), ['applied', 'applied', 'applied']);
    assert.equal((await rawHeartbeat(service, a.token, a.deviceId, 3)).body.data.cursor, 3);

    // 超过保留期：A 是唯一活跃设备且已确认到 3 → s1 墓碑被回收，compactionFloor=3
    clock.advance(RETENTION + DAY);
    const hb = await rawHeartbeat(service, a.token, a.deviceId, 3);
    assert.deepEqual(hb.body.data, { cursor: 3, tombstonesReclaimed: 1, compactionFloor: 3 });

    // 客户端 B：本地还保留着删除前状态（离线队列：基于 s1 v1 的修改 + 新建 s2）
    const transport = createTransport(service);
    const pendingClient = makeClient(service, { clock: clock.now, transport, deviceName: 'B（重装）' });
    transport.state.offline = true;
    const opX = await pendingClient.client.enqueue({ entity: 'library', entityId: 'library:s1', fields: { title: 'B 删除前的离线修改' }, baseVersion: 1 });
    const opY = await pendingClient.client.enqueue({ entity: 'library', entityId: 'library:s2', fields: { favorite: true, title: 'B 离线新建' }, baseVersion: 0 });
    assert.equal(opX.ok, true);
    assert.equal(opY.ok, true);
    const opXId = opX.data.change.opId;
    const opYId = opY.data.change.opId;
    // 离线期间入队保留本地占位 deviceId
    assert.equal(opX.data.change.deviceId, (await pendingClient.client.state()).localDeviceId);

    // 联网后首次 syncOnce：注册 → push 携带旧游标 0 被 409 拒绝 → 快照 → 重基 → 重推 → 拉取
    transport.state.offline = false;
    const result = await pendingClient.client.syncOnce();
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.data.snapshotUsed, true);
    assert.equal(result.data.cursor, 4);
    assert.equal(result.data.pendingCount, 0);
    assert.equal(result.data.retryable, false);
    assert.deepEqual(result.data.dropped, [{ opId: opXId, reason: 'TOMBSTONED' }]);
    const appliedIds = result.data.applied.map((rec) => `${rec.entityId}@${rec.dataVersion}`);
    assert.deepEqual(appliedIds, ['library:s3@3', 'library:s2@4']);
    // 请求序列：register → push(409) → snapshot → push(成功) → pull → heartbeat
    assert.deepEqual(transport.log.map((entry) => `${entry.method} ${entry.path.split('?')[0]}`), [
      'POST /register',
      'POST /push',
      'GET /snapshot',
      'POST /push',
      'GET /pull',
      'POST /heartbeat',
    ]);
    assert.equal(transport.log[1].body.cursor, 0, '首次 push 携带旧游标（被 409 拒绝）');
    assert.equal(transport.log[3].body.cursor, 3, '重基后的 push 携带快照游标');
    assert.deepEqual(transport.log[3].body.ops.map((op) => op.opId), [opYId]);
    assert.equal(transport.log[3].body.ops[0].baseVersion, 0);

    const bState = await pendingClient.client.state();
    assert.equal(bState.registered, true);
    assert.equal(bState.tokenInvalid, false);
    assert.match(bState.deviceId, UUID_RE);

    // 服务端最终状态：s1 未复活；s2 为新设备 B 创建（deviceId 改写为服务端身份）；s3 保留
    const snap = await call(service, { path: '/snapshot', token: a.token });
    assert.equal(snap.status, 200);
    assert.deepEqual(snap.body.data.records.map((rec) => rec.entityId), ['library:s3', 'library:s2']);
    assert.equal(snap.body.data.cursor, 4);
    const s2 = snap.body.data.records[1];
    assert.equal(s2.deviceId, bState.deviceId);
    assert.deepEqual(s2.fields, { favorite: true, title: 'B 离线新建' });
    assert.equal(snap.body.data.records.some((rec) => rec.entityId === 'library:s1'), false, '墓碑前离线修改不得复活 s1');

    // 服务端兜底：即使有客户端绕过重基直接推送旧基线（baseVersion>0）也不得复活已压缩记录
    const bypass = await rawPush(service, a.token, a.deviceId, [
      rawOp(clock, 'library', 'library:s1', { favorite: true, title: '绕过重基' }, { opId: 'bypass-1', deviceId: a.deviceId, baseVersion: 1 }),
      rawOp(clock, 'library', 'library:s9', { favorite: true, title: '过期基线' }, { opId: 'bypass-2', deviceId: a.deviceId, baseVersion: 2 }),
    ], { cursor: 4 });
    assert.equal(bypass.status, 200);
    assert.equal(bypass.body.data.results[0].status, 'ignored');
    assert.equal(bypass.body.data.results[0].reason, 'STALE_BASE');
    assert.equal(bypass.body.data.results[1].status, 'ignored');
    assert.equal(bypass.body.data.results[1].reason, 'STALE_BASE');
    assert.equal(bypass.body.data.cursor, 4);

    // A 随后可通过 pull 拉到 B 离线新建的 s2
    const pull = await call(service, { path: '/pull?since=3', token: a.token });
    assert.deepEqual(pull.body.data.changes.map((rec) => rec.entityId), ['library:s2']);
  } finally {
    await service.close();
    removeTempDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 12. 重启恢复：state.json 持久化、令牌哈希复用、opReceipts/压缩水位保留
// ---------------------------------------------------------------------------

test('重启恢复：同 dataDir 重新创建服务后游标/记录/设备/opId 回执/压缩水位保留，旧令牌继续有效，params 校验', async () => {
  const clock = createClock();
  const dir = makeTempDir('sync-e2e-restart');
  let s1;
  try {
    s1 = createSyncService({ dataDir: dir, clock: clock.now, tombstoneRetentionMs: 10 * DAY });
    const a = await registerRaw(s1, clock, { deviceName: 'A' });
    const b = await registerRaw(s1, clock, { deviceName: 'B' });
    await rawPush(s1, a.token, a.deviceId, [
      rawOp(clock, 'library', 'library:r1', { favorite: true, title: 'r1' }, { opId: 'r-op-1', deviceId: a.deviceId }),
      rawOp(clock, 'library', 'library:r2', { favorite: true, title: 'r2' }, { opId: 'r-op-2', deviceId: a.deviceId }),
    ]);
    await s1.close();
    assert.deepEqual(fs.readdirSync(dir), ['state.json']);

    // 第一次重启：状态完整
    let s2 = createSyncService({ dataDir: dir, clock: clock.now, tombstoneRetentionMs: 10 * DAY });
    let health = await call(s2, { path: '/health' });
    assert.equal(health.body.data.cursor, 2);
    let pull = await call(s2, { path: '/pull?since=0', token: a.token });
    assert.equal(pull.status, 200, '重启后旧令牌（仅存 sha256）仍有效');
    assert.deepEqual(pull.body.data.changes.map((rec) => rec.entityId), ['library:r1', 'library:r2']);
    // opId 回执也持久化：重推 r-op-1 返回首次回执，不产生新版本
    pull = await rawPush(s2, a.token, a.deviceId, [rawOp(clock, 'library', 'library:r1', { favorite: false }, { opId: 'r-op-1', deviceId: a.deviceId })]);
    assert.deepEqual(pull.body.data.results[0], { opId: 'r-op-1', status: 'applied', dataVersion: 1, reason: 'CREATED' });
    assert.equal(pull.body.data.cursor, 2);
    // 重启后继续写入
    const r3 = await rawPush(s2, a.token, a.deviceId, [rawOp(clock, 'library', 'library:r3', { favorite: true }, { opId: 'r-op-3', deviceId: a.deviceId })]);
    assert.equal(r3.body.data.results[0].dataVersion, 3);
    // 删除 r1（v4），撤销 B，推进保留期
    const del = await rawPush(s2, a.token, a.deviceId, [rawOp(clock, 'library', 'library:r1', {}, { opId: 'r-op-4', deviceId: a.deviceId, tombstone: true, baseVersion: 1 })]);
    assert.equal(del.body.data.results[0].dataVersion, 4);
    const revoked = await call(s2, { method: 'POST', path: '/devices/revoke', token: a.token, body: { deviceId: b.deviceId } });
    assert.equal(revoked.status, 200);
    await s2.close();

    // 第二次重启（时钟推进 11 天）：心跳触发回收 r1，压缩水位推至 5
    clock.advance(11 * DAY);
    const s3 = createSyncService({ dataDir: dir, clock: clock.now, tombstoneRetentionMs: 10 * DAY });
    const hb = await rawHeartbeat(s3, a.token, a.deviceId, 4);
    assert.deepEqual(hb.body.data, { cursor: 5, tombstonesReclaimed: 1, compactionFloor: 5 });
    await s3.close();

    // 第三次重启：压缩水位与墓碑状态已落盘：pull since<5 仍 409，snapshot 不再含 r1
    const s4 = createSyncService({ dataDir: dir, clock: clock.now, tombstoneRetentionMs: 10 * DAY });
    try {
      assert.equal((await call(s4, { path: '/health' })).body.data.cursor, 5);
      for (const since of [0, 4]) {
        const expired = await call(s4, { path: `/pull?since=${since}`, token: a.token });
        assertError(expired, 409, 'CURSOR_EXPIRED');
        assert.equal(expired.body.error.details.snapshotRequired, true);
      }
      const snap = await call(s4, { path: '/snapshot', token: a.token });
      assert.deepEqual(snap.body.data.records.map((rec) => rec.entityId), ['library:r2', 'library:r3']);
      assert.equal(snap.body.data.cursor, 5);
      const hb4 = await rawHeartbeat(s4, a.token, a.deviceId, 5);
      assert.deepEqual(hb4.body.data, { cursor: 5, tombstonesReclaimed: 0, compactionFloor: 5 });
      // 已撤销设备的令牌在重启后仍被拒绝
      assertError(await call(s4, { path: '/pull?since=5', token: b.token }), 403, 'PERMISSION_DENIED');
      // 重启后可继续写入
      const r5 = await rawPush(s4, a.token, a.deviceId, [rawOp(clock, 'library', 'library:r5', { favorite: true }, { opId: 'r-op-5', deviceId: a.deviceId })], { cursor: 5 });
      assert.equal(r5.body.data.results[0].dataVersion, 6);
    } finally {
      await s4.close();
    }
    // close 后拒绝服务；close 幂等
    const afterClose = await call(s4, { path: '/health' });
    assertError(afterClose, 503, 'INTERNAL', true);
    await s4.close();

    // 损坏的 state.json 明确报错而非静默清空
    const corruptDir = makeTempDir('sync-e2e-corrupt');
    try {
      fs.writeFileSync(path.join(corruptDir, 'state.json'), '{not json', 'utf8');
      assert.throws(() => createSyncService({ dataDir: corruptDir, clock: clock.now }), /损坏/);
    } finally {
      removeTempDir(corruptDir);
    }
    // 参数校验
    assert.throws(() => createSyncService({}), /dataDir/);
    assert.throws(() => createSyncService({ dataDir: dir, clock: 'nope' }), /clock/);
    await s1.close();
  } finally {
    removeTempDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 13. 令牌撤销对客户端的作用：AUTH_REQUIRED、停止写请求、保留 pending；重新注册后恢复
// ---------------------------------------------------------------------------

test('客户端令牌撤销：syncOnce 返回 AUTH_REQUIRED（非重试）、不再发请求、pending 保留；重新注册后 deviceId 改写并成功补推', async () => {
  const clock = createClock();
  const SETUP_KEY = 'client-setup-key-1234567890';
  const { service, dir } = createService(clock, { setupKey: SETUP_KEY });
  try {
    // 错误 setupKey：注册失败，不可重试，不留下半注册状态，pending 保留
    const wrong = makeClient(service, { clock: clock.now, setupKey: 'wrong-key', deviceName: '错误密钥' });
    await wrong.client.enqueue({ entity: 'library', entityId: 'library:w1', fields: { favorite: true } });
    let r = await wrong.client.syncOnce();
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'PERMISSION_DENIED');
    assert.equal(r.error.retryable, false);
    let s = await wrong.client.state();
    assert.equal(s.registered, false);
    assert.equal(s.hasToken, false);
    assert.equal(s.pendingCount, 1);
    assert.equal(JSON.stringify(r).includes('token'), false);

    const a = makeClient(service, { clock: clock.now, setupKey: SETUP_KEY, deviceName: 'A' });
    const b = makeClient(service, { clock: clock.now, setupKey: SETUP_KEY, deviceName: 'B' });
    assert.equal((await a.client.syncOnce()).ok, true);
    assert.equal((await b.client.syncOnce()).ok, true);
    // A 写一条，B 拉取（让 B 有游标）
    await a.client.enqueue({ entity: 'library', entityId: 'library:a1', fields: { favorite: true, title: 'A1' } });
    assert.equal((await a.client.syncOnce()).ok, true);
    assert.equal((await b.client.syncOnce()).ok, true);
    const bOldId = (await b.client.state()).deviceId;
    assert.equal((await b.client.state()).cursor, 1);

    // B 离线入队（未确认）
    b.transport.state.offline = true;
    const queued = await b.client.enqueue({ entity: 'library', entityId: 'library:b1', fields: { favorite: true, title: 'B 离线' } });
    assert.equal(queued.ok, true);
    const pendingOpId = queued.data.change.opId;
    // 离线期间 syncOnce：可重试失败，pending 保留
    r = await b.client.syncOnce();
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'NETWORK_ERROR');
    assert.equal(r.error.retryable, true);
    assert.equal((await b.client.state()).pendingCount, 1);

    // 部署方撤销 B（带 setupKey 头）
    const revoked = await call(service, {
      method: 'POST',
      path: '/devices/revoke',
      headers: { 'X-HongGuo-Setup-Key': SETUP_KEY },
      body: { deviceId: bOldId },
    });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.data.device.revokedAt, clock.now());

    // B 恢复网络：push 收到 403 → AUTH_REQUIRED 非重试；pending 保留；token 清除并标记失效
    b.transport.state.offline = false;
    const logBefore = b.transport.log.length;
    r = await b.client.syncOnce();
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'AUTH_REQUIRED');
    assert.equal(r.error.retryable, false);
    s = await b.client.state();
    assert.equal(s.tokenInvalid, true);
    assert.equal(s.hasToken, false);
    assert.equal(s.pendingCount, 1);
    assert.deepEqual(s.pendingOpIds, [pendingOpId]);
    assert.equal(b.transport.log.length, logBefore + 1);
    assert.equal(b.transport.log.at(-1).method, 'POST');
    assert.equal(b.transport.log.at(-1).path, '/push');
    assert.equal(typeof b.transport.log.at(-1).token, 'string', '失效前最后一次请求仍携带原令牌，由服务端 403 撤销');
    // 令牌失效后不再发出任何网络请求（即使再次 syncOnce / pullSnapshot）；本地数据与 pending 保留
    const logAfterAuthFailure = b.transport.log.length;
    r = await b.client.syncOnce();
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'AUTH_REQUIRED');
    r = await b.client.pullSnapshot();
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'AUTH_REQUIRED');
    assert.equal(b.transport.log.length, logAfterAuthFailure, '令牌失效后不得再发网络请求');
    assert.equal((await b.client.pending()).length, 1);
    assert.equal((await b.client.pending())[0].opId, pendingOpId);

    // 重新注册（如用户重新登录/管理员重新授权）：新 deviceId；pending 的 deviceId 改写为新身份，opId 不变；补推成功
    const reg = await b.client.register({ setupKey: SETUP_KEY });
    assert.equal(reg.ok, true);
    assert.notEqual(reg.data.deviceId, bOldId);
    s = await b.client.state();
    assert.equal(s.tokenInvalid, false);
    assert.equal(s.hasToken, true);
    assert.equal(s.registered, true);
    const pendingAfterReg = await b.client.pending();
    assert.equal(pendingAfterReg.length, 1);
    assert.equal(pendingAfterReg[0].opId, pendingOpId);
    assert.equal(pendingAfterReg[0].deviceId, s.deviceId);
    r = await b.client.syncOnce();
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.data.pendingCount, 0);
    assert.equal(r.data.cursor, 2);
    const b1 = r.data.applied.find((rec) => rec.entityId === 'library:b1');
    assert.ok(b1, 'B 重新注册后离线变更应成功应用');
    assert.equal(b1.deviceId, s.deviceId);
    assert.equal(b1.dataVersion, 2);
    // A 能看到 B 的新记录
    r = await a.client.syncOnce();
    assert.equal(r.ok, true);
    assert.equal(r.data.cursor, 2);
    assert.deepEqual(r.data.applied.map((rec) => rec.entityId), ['library:b1']);
    // 旧设备 B 令牌在服务端已被撤销且不再可用
    assert.equal((await call(service, { path: '/devices', token: a.transport.log.at(-1).token })).status, 200);
  } finally {
    await service.close();
    removeTempDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 14. 并发：服务端串行、opId 幂等、双客户端并发合并收敛
// ---------------------------------------------------------------------------

test('并发请求串行执行：30 个并发 push 不丢更新、dataVersion 连续唯一；并发同 opId 只生效一次；两客户端并发写同一实体字段并集收敛', async () => {
  const clock = createClock();
  const { service, dir } = createService(clock);
  try {
    const a = await registerRaw(service, clock, { deviceName: 'A' });
    const requests = [];
    for (let i = 0; i < 30; i += 1) {
      requests.push(
        rawPush(service, a.token, a.deviceId, [
          rawOp(clock, 'library', `library:c${i}`, { favorite: true, title: `并发 ${i}` }, { opId: `c-${i}`, deviceId: a.deviceId }),
        ]),
      );
    }
    const responses = await Promise.all(requests);
    const versions = responses.map((res) => {
      assert.equal(res.status, 200);
      assert.equal(res.body.data.results[0].status, 'applied');
      return res.body.data.results[0].dataVersion;
    });
    assert.deepEqual([...versions].sort((x, y) => x - y), Array.from({ length: 30 }, (_, i) => i + 1));
    assert.equal((await call(service, { path: '/health' })).body.data.cursor, 30);
    const snap = await call(service, { path: '/snapshot', token: a.token });
    assert.equal(snap.body.data.records.length, 30);
    assert.deepEqual(snap.body.data.records.map((rec) => rec.dataVersion), Array.from({ length: 30 }, (_, i) => i + 1));

    // 同一 opId 并发推送 8 次：只应用一次，所有响应返回同一回执
    const sameOp = () => rawOp(clock, 'library', 'library:dup', { favorite: true }, { opId: 'dup-op', deviceId: a.deviceId });
    const dupResponses = await Promise.all(Array.from({ length: 8 }, () => rawPush(service, a.token, a.deviceId, [sameOp()])));
    for (const res of dupResponses) {
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.data.results[0], { opId: 'dup-op', status: 'applied', dataVersion: 31, reason: 'CREATED' });
    }
    assert.equal((await call(service, { path: '/health' })).body.data.cursor, 31);
    // 落盘一致：state.json 记录数与游标一致
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    assert.equal(Object.keys(onDisk.records).length, 31);
    assert.equal(onDisk.cursor, 31);

    // 两个客户端并发写同一实体不同字段：字段级合并取并集，最终从任一客户端快照看到的记录一致
    const a1 = makeClient(service, { clock: clock.now, deviceName: 'C1' });
    const a2 = makeClient(service, { clock: clock.now, deviceName: 'C2' });
    assert.equal((await a1.client.syncOnce()).ok, true);
    assert.equal((await a2.client.syncOnce()).ok, true);
    await a1.client.enqueue({ entity: 'library', entityId: 'library:concurrent', fields: { favorite: true, title: '来自 C1' } });
    await a2.client.enqueue({ entity: 'library', entityId: 'library:concurrent', fields: { followed: true, managed: true } });
    const [r1, r2] = await Promise.all([a1.client.syncOnce(), a2.client.syncOnce()]);
    assert.equal(r1.ok, true, JSON.stringify(r1));
    assert.equal(r2.ok, true, JSON.stringify(r2));
    // 再各同步一次收敛
    const [r3, r4] = await Promise.all([a1.client.syncOnce(), a2.client.syncOnce()]);
    assert.equal(r3.ok, true);
    assert.equal(r4.ok, true);
    const finalSnap = await call(service, { path: '/snapshot', token: a.token });
    const finalRecord = finalSnap.body.data.records.find((rec) => rec.entityId === 'library:concurrent');
    assert.ok(finalRecord);
    assert.equal(finalRecord.fields.favorite, true);
    assert.equal(finalRecord.fields.followed, true);
    assert.equal(finalRecord.fields.managed, true);
    assert.equal(finalRecord.fields.title, '来自 C1');
    const view1 = (await a1.client.pullSnapshot()).data.records.find((rec) => rec.entityId === 'library:concurrent');
    const view2 = (await a2.client.pullSnapshot()).data.records.find((rec) => rec.entityId === 'library:concurrent');
    assert.deepEqual(view1, finalRecord);
    assert.deepEqual(view2, finalRecord);
    // 两客户端写入各消耗一个版本（共 +2）
    const version = finalRecord.dataVersion;
    assert.ok(version === 33 || version === 34, `并发两次写入后版本应为 33 或 34，实际 ${version}`);
  } finally {
    await service.close();
    removeTempDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 15. 时钟异常：未来 updatedAt 钳制到 now + 5 分钟；非法 updatedAt 拒绝
// ---------------------------------------------------------------------------

test('时钟异常：超过 now+5 分钟的未来时间钳制到 now（按 deviceId/opId 决胜）；恰好边界不钳制；非法时间拒绝；负时间归 0', async () => {
  const clock = createClock();
  const { service, dir } = createService(clock);
  try {
    const a = await registerRaw(service, clock, { deviceName: 'A' });
    const t0 = clock.now();
    const push = (ops) => rawPush(service, a.token, a.deviceId, ops);
    const record = async (entityId) => (await call(service, { path: '/snapshot', token: a.token })).body.data.records.find((rec) => rec.entityId === entityId);

    // 来自"未来 10 天"的写入：规范化到 now（不是 now+skew）
    let res = await push([rawOp(clock, 'library', 'library:t1', { favorite: true, title: '未来 10 天' }, { opId: 'clock-a', deviceId: a.deviceId, updatedAt: t0 + 10 * DAY })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    assert.equal(res.body.data.results[0].dataVersion, 1);
    let rec = await record('library:t1');
    assert.equal(rec.updatedAt, t0);

    // 同样来自未来 4 天（钳制后同为 t0，deviceId 相同）：opId 字典序更大者胜
    res = await push([rawOp(clock, 'library', 'library:t1', { title: '未来 4 天' }, { opId: 'clock-b', deviceId: a.deviceId, updatedAt: t0 + 4 * DAY })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    assert.equal(res.body.data.results[0].dataVersion, 2);
    rec = await record('library:t1');
    assert.equal(rec.updatedAt, t0);
    assert.equal(rec.fields.title, '未来 4 天');

    // 钳制后同刻、opId 字典序更小：过期被忽略
    res = await push([rawOp(clock, 'library', 'library:t1', { title: '未来更小 opId' }, { opId: 'clock-0', deviceId: a.deviceId, updatedAt: t0 + 3 * DAY })]);
    assert.equal(res.body.data.results[0].status, 'ignored');
    assert.equal(res.body.data.results[0].reason, 'STALE_FIELDS');
    assert.equal(res.body.data.cursor, 2);

    // 恰好等于 now + 5 分钟：规则为 updatedAt > now+skew 才钳制 → 保留原值，胜过被钳制到 t0 的写入
    res = await push([rawOp(clock, 'library', 'library:t1', { title: '恰好边界' }, { opId: 'clock-c', deviceId: a.deviceId, updatedAt: t0 + SKEW })]);
    assert.equal(res.body.data.results[0].status, 'applied');
    assert.equal(res.body.data.results[0].dataVersion, 3);
    rec = await record('library:t1');
    assert.equal(rec.updatedAt, t0 + SKEW);
    assert.equal(rec.fields.title, '恰好边界');

    // 超出边界 1ms：钳制到 t0 → 输给边界内的 t0+SKEW
    res = await push([rawOp(clock, 'library', 'library:t1', { title: '超出 1ms' }, { opId: 'clock-d', deviceId: a.deviceId, updatedAt: t0 + SKEW + 1 })]);
    assert.equal(res.body.data.results[0].status, 'ignored');
    assert.equal(res.body.data.results[0].reason, 'STALE_FIELDS');

    // 设备时钟严重偏慢（负时间/0）：不是非法输入，规范化为 0（最低优先级），新实体仍可创建
    res = await push([
      rawOp(clock, 'library', 'library:neg-1', { favorite: true, title: '负时间' }, { opId: 'clock-neg-1', deviceId: a.deviceId, updatedAt: -1 }),
      rawOp(clock, 'library', 'library:neg-2', { favorite: true }, { opId: 'clock-neg-2', deviceId: a.deviceId, updatedAt: 0 }),
    ]);
    assert.equal(res.body.data.results[0].status, 'applied');
    assert.equal(res.body.data.results[1].status, 'applied');
    assert.equal((await record('library:neg-1')).updatedAt, 0);
    assert.equal((await record('library:neg-2')).updatedAt, 0);
    // 旧时间（归 0 后同刻）且 opId 字典序更小 → 不会覆盖已有字段
    res = await push([rawOp(clock, 'library', 'library:neg-1', { title: '负时间篡改' }, { opId: 'clock-neg-0', deviceId: a.deviceId, updatedAt: -5 })]);
    assert.equal(res.body.data.results[0].status, 'ignored');
    assert.equal(res.body.data.results[0].reason, 'STALE_FIELDS');

    // 非法 updatedAt：非数字、null、布尔、对象、数组、Infinity、缺失 → rejected VALIDATION_ERROR
    const badTimes = ['abc', null, true, {}, [], Number.POSITIVE_INFINITY];
    for (let i = 0; i < badTimes.length; i += 1) {
      const op = rawOp(clock, 'library', `library:bad-time-${i}`, { favorite: true }, { opId: `bad-time-${i}`, deviceId: a.deviceId, updatedAt: badTimes[i] });
      const bad = await push([op]);
      assert.equal(bad.body.data.results[0].status, 'rejected', `updatedAt=${String(badTimes[i])} 应拒绝`);
      assert.equal(bad.body.data.results[0].code, 'VALIDATION_ERROR');
    }
    const missingTime = rawOp(clock, 'library', 'library:missing-time', { favorite: true }, { opId: 'missing-time', deviceId: a.deviceId });
    delete missingTime.updatedAt;
    assert.equal((await push([missingTime])).body.data.results[0].status, 'rejected');
    assert.equal((await call(service, { path: '/health' })).body.data.cursor, 5, '非法操作不消耗版本');
  } finally {
    await service.close();
    removeTempDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 16. 队列语义：首个 syncOnce 注册并补推注册前离线入队的变更（deviceId 改写、opId 不变）
// ---------------------------------------------------------------------------

test('注册前离线入队：首次 syncOnce 先注册再把队列 deviceId 改写为服务端身份后推送（opId/fields/updatedAt 不变）', async () => {
  const clock = createClock();
  const { service, dir } = createService(clock);
  try {
    const transport = createTransport(service);
    const storage = makeMemoryStorage();
    const c = makeClient(service, { clock: clock.now, transport, storage, deviceName: '离线入队' });
    const e1 = await c.client.enqueue({ entity: 'library', entityId: 'library:off-1', fields: { favorite: true, title: '离线收藏' } });
    assert.equal(e1.ok, true);
    assert.equal(e1.data.change.deviceId, (await c.client.state()).localDeviceId);
    // 传入 dataVersion（即使 undefined 以外任意值）被客户端拒绝
    const badVersion = await c.client.enqueue({ entity: 'library', entityId: 'library:off-bad', fields: { favorite: true }, dataVersion: 5 });
    assert.equal(badVersion.ok, false);
    assert.equal(badVersion.error.code, 'VALIDATION_ERROR');
    assert.ok(badVersion.error.details.errors.includes('DATA_VERSION_NOT_ALLOWED'));
    const badVersionNull = await c.client.enqueue({ entity: 'library', entityId: 'library:off-bad', fields: { favorite: true }, dataVersion: null });
    assert.equal(badVersionNull.ok, false);
    // 重复 opId 幂等
    const opId = e1.data.change.opId;
    const dup = await c.client.enqueue({ entity: 'library', entityId: 'library:off-1', fields: { favorite: false }, opId });
    assert.equal(dup.ok, true);
    assert.equal(dup.data.duplicate, true);
    assert.equal((await c.client.pending()).length, 1);

    // 应用重启（同 storage 新实例）：队列恢复
    const c2 = makeClient(service, { clock: clock.now, transport, storage, deviceName: '离线入队' });
    assert.equal((await c2.client.pending()).length, 1);
    assert.deepEqual((await c2.client.pending())[0], e1.data.change);

    const result = await c2.client.syncOnce();
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.data.cursor, 1);
    assert.equal(result.data.pendingCount, 0);
    assert.equal(result.data.applied.length, 1);
    const st = await c2.client.state();
    assert.match(st.deviceId, UUID_RE);
    assert.equal(result.data.applied[0].deviceId, st.deviceId);
    assert.equal(result.data.applied[0].fields.title, '离线收藏');
    // 服务端视角：记录归属服务端分配的 deviceId；送出的 op 身份不变（opId/updatedAt/fields）
    const pushEntry = transport.log.find((entry) => entry.path === '/push');
    assert.equal(pushEntry.body.ops[0].opId, opId);
    assert.equal(pushEntry.body.ops[0].deviceId, st.deviceId);
    assert.deepEqual(pushEntry.body.ops[0].fields, { favorite: true, title: '离线收藏' });
    assert.equal(pushEntry.body.deviceId, st.deviceId);
    // 原始占位 deviceId 出现在注册请求之前，但从未发给服务端作为推送身份
    assert.equal(transport.log[0].path, '/register');
    const raw = fs.readFileSync(path.join(dir, 'state.json'), 'utf8');
    const persisted = JSON.parse(raw);
    const record = persisted.records['library:off-1'];
    assert.equal(record.deviceId, st.deviceId);
    assert.equal(record.lastOpId, opId);
  } finally {
    await service.close();
    removeTempDir(dir);
  }
});
