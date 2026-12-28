// 客户端同步引擎单元测试：离线入队、注册、推送回执、分页、409/快照重基、令牌撤销、命名空间隔离、纯函数夹具。
// 使用脚本化假服务端（不启动真实 HTTP 服务）；真实服务端的端到端测试在 server/sync/__tests__/sync-e2e.test.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSyncClient,
  rebasePending,
  retryDelay,
  syncStorageKey,
  SYNC_PUSH_BATCH_SIZE,
  SYNC_PULL_LIMIT,
  RETRY_MAX_MS,
} from '../sync/client-engine.mjs';
import { clone, deepFreeze, loadConformance, makeMemoryStorage, sortedStrings } from './sync-test-utils.mjs';

const NOW = 1790000000000;

function okBody(data) {
  return { ok: true, data };
}

function errBody(code, message, extra = {}) {
  const error = { code, message, retryable: extra.retryable === true };
  if (extra.details !== undefined) error.details = extra.details;
  return { ok: false, error };
}

// 脚本化假服务端：默认实现一个最小 but 真实形状的 register/push/pull/snapshot/heartbeat。
// server.handler(req) 返回非 undefined 时优先（覆盖默认行为）；server.throwOnRequest 模拟断网。
function createFakeServer() {
  const server = {
    log: [],
    handler: null,
    throwOnRequest: false,
    cursor: 0,
    nextDevice: 1,
    deviceId: null,
    token: null,
    pushStatus: 'applied',
  };
  server.resetLog = () => {
    server.log.length = 0;
  };
  server.request = async (req) => {
    const entry = {
      method: req.method,
      path: req.path,
      body: req.body === undefined ? undefined : JSON.parse(JSON.stringify(req.body)),
      token: req.token,
      headers: req.headers ? { ...req.headers } : {},
    };
    server.log.push(entry);
    if (server.throwOnRequest) throw new Error('offline');
    if (server.handler) {
      const custom = await server.handler(req, server);
      if (custom !== undefined) return custom;
    }
    const pathname = req.path.split('?')[0];
    if (pathname === '/register') {
      const n = server.nextDevice;
      server.nextDevice += 1;
      server.deviceId = `srv-dev-${n}`;
      server.token = `tok-secret-${n}-0123456789abcdef`;
      return {
        status: 201,
        body: okBody({ deviceId: server.deviceId, token: server.token, protocol: { version: '1.0', minMajor: 1, maxMajor: 1 }, cursor: server.cursor }),
      };
    }
    if (pathname === '/push') {
      const results = (req.body?.ops || []).map((op) => ({ opId: op.opId, status: server.pushStatus, dataVersion: server.cursor }));
      return { status: 200, body: okBody({ results, cursor: server.cursor }) };
    }
    if (pathname === '/pull') return { status: 200, body: okBody({ changes: [], cursor: server.cursor, hasMore: false }) };
    if (pathname === '/snapshot') {
      return { status: 200, body: okBody({ cursor: server.cursor, protocol: { version: '1.0', minMajor: 1, maxMajor: 1 }, records: [] }) };
    }
    if (pathname === '/heartbeat') return { status: 200, body: okBody({ cursor: server.cursor, tombstonesReclaimed: 0 }) };
    return { status: 404, body: errBody('NOT_FOUND', 'no route') };
  };
  return server;
}

function makeClient(server, storage, extra = {}) {
  let counter = 0;
  const generateId = extra.generateId || ((prefix) => `${prefix}-${++counter}`);
  const client = createSyncClient({
    transport: { request: (req) => server.request(req) },
    storage,
    clock: () => NOW,
    generateId,
    ...extra,
  });
  return { client, generateId };
}

function paths(server) {
  return server.log.map((entry) => `${entry.method} ${entry.path}`);
}

test('夹具 client-queue.json :: retryDelay 确定性退避（指数 + 抖动，上限 60s）', () => {
  const fixture = loadConformance('client-queue.json');
  assert.ok(fixture.retryDelay.length >= 10);
  for (const entry of fixture.retryDelay) {
    const actual = retryDelay(entry.attempt, entry.options || {});
    assert.equal(actual, entry.expected, `attempt=${entry.attempt} options=${JSON.stringify(entry.options || {})}`);
    // 确定性：重复调用结果一致
    assert.equal(retryDelay(entry.attempt, entry.options || {}), actual);
  }
  // 上限 60s，且随 attempt 非递减（同 options）
  let previous = 0;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const delay = retryDelay(attempt, { seed: 5 });
    assert.ok(delay >= previous, `attempt=${attempt} 应非递减`);
    assert.ok(delay <= RETRY_MAX_MS, `attempt=${attempt} 不得超过上限`);
    assert.ok(delay >= Math.min(RETRY_MAX_MS, 1000 * 2 ** attempt), `attempt=${attempt} 不应低于指数基数`);
    previous = delay;
  }
  assert.equal(retryDelay(50), RETRY_MAX_MS);
  assert.equal(retryDelay(0, { jitter: 0 }), 1000);
  assert.equal(retryDelay(Number.NaN, { jitter: 0 }), 1000);
});

test('夹具 client-queue.json :: rebasePending 快照重基（不修改入参）', () => {
  const fixture = loadConformance('client-queue.json');
  assert.ok(fixture.rebasePending.length >= 8);
  for (const entry of fixture.rebasePending) {
    const pending = deepFreeze(clone(entry.pending));
    const snapshot = deepFreeze(clone(entry.snapshot));
    const before = JSON.stringify(pending);
    const outcome = rebasePending(pending, snapshot);
    assert.equal(JSON.stringify(pending), before, `${entry.name}: 不得修改 pending 入参`);
    assert.deepEqual(outcome.pending, entry.expected.pending, `${entry.name}: pending`);
    assert.deepEqual(
      outcome.dropped.map((item) => ({ opId: item.op?.opId ?? null, reason: item.reason })),
      entry.expected.dropped,
      `${entry.name}: dropped`,
    );
    // 保留项的操作身份（opId/fields/updatedAt/deviceId）与入队时一致
    for (let i = 0; i < outcome.pending.length; i += 1) {
      const kept = outcome.pending[i];
      const original = entry.pending.find((op) => op.opId === kept.opId);
      assert.ok(original, `${entry.name}: 保留操作必须来自原队列`);
      assert.deepEqual(kept.fields, original.fields, `${entry.name}: fields 保留`);
      assert.equal(kept.updatedAt, original.updatedAt, `${entry.name}: updatedAt 保留`);
    }
  }
  // 非数组/缺 records 容错
  assert.deepEqual(rebasePending(null, null), { pending: [], dropped: [] });
  const droppedInvalid = rebasePending([null, { entityId: 'library:s1' }], { records: [] });
  assert.equal(droppedInvalid.dropped.length, 1);
  assert.equal(droppedInvalid.dropped[0].reason, 'INVALID_OP');
  assert.deepEqual(droppedInvalid.pending, [{ entityId: 'library:s1', baseVersion: 0, fields: undefined }]);
});

test('enqueue：离线校验、持久化、默认字段、重复 opId 幂等、不触发网络', async () => {
  const server = createFakeServer();
  const storage = makeMemoryStorage();
  let counter = 0;
  const { client } = makeClient(server, storage, { generateId: (prefix) => `${prefix}-${++counter}` });
  assert.equal(server.log.length, 0);

  const first = await client.enqueue({ entity: 'library', entityId: 'library:s1', fields: { favorite: true } });
  assert.equal(first.ok, true);
  const change = first.data.change;
  assert.equal(change.protocolVersion, '1.0');
  assert.equal(change.opId, 'op-2'); // dev-1 已用于本地占位设备 ID
  assert.equal(change.baseVersion, 0);
  assert.equal(change.updatedAt, NOW);
  assert.equal(change.tombstone, false);
  assert.equal(change.deviceId, 'dev-1'); // 注册前的本地安装级占位设备 ID
  assert.equal(first.data.pendingCount, 1);

  // 重复 opId：不重复入队
  const dup = await client.enqueue({ entity: 'library', entityId: 'library:s1', fields: { favorite: false }, opId: 'op-2' });
  assert.equal(dup.ok, true);
  assert.equal(dup.data.duplicate, true);
  assert.equal(dup.data.pendingCount, 1);
  assert.deepEqual(dup.data.change.fields, { favorite: true });

  // 各类校验失败：返回 VALIDATION_ERROR 且不落盘
  const invalidInputs = [
    [{ entity: 'library', entityId: 'watch:s1:v1' }, 'ENTITY_ID_MISMATCH'],
    [{ entity: 'bookmark', entityId: 'bookmark:s1' }, 'ENTITY_INVALID'],
    [{ entity: 'library', entityId: 'library:s1', fields: [] }, 'FIELDS_INVALID'],
    [{ entity: 'library', entityId: 'library:s1', baseVersion: -1 }, 'BASE_VERSION_INVALID'],
    [{ entity: 'library', entityId: 'library:s1', updatedAt: 'now' }, 'UPDATED_AT_INVALID'],
    [{ entity: 'library', entityId: 'library:s1', tombstone: 'yes' }, 'TOMBSTONE_INVALID'],
    [{ entity: 'library', entityId: 'library:s1', dataVersion: 3 }, 'DATA_VERSION_NOT_ALLOWED'],
    [null, 'CHANGE_NOT_OBJECT'],
  ];
  for (const [input, code] of invalidInputs) {
    const outcome = await client.enqueue(input);
    assert.equal(outcome.ok, false, `应拒绝 ${code}`);
    assert.equal(outcome.error.code, 'VALIDATION_ERROR');
    assert.equal(outcome.error.retryable, false);
    assert.ok(outcome.error.details.errors.includes(code), `应包含 ${code}，实际 ${outcome.error.details.errors.join(',')}`);
  }
  assert.equal((await client.state()).pendingCount, 1);

  // 新实例共享同一 storage：队列仍在（已持久化）
  const { client: reopened } = makeClient(createFakeServer(), storage);
  const summary = await reopened.state();
  assert.equal(summary.pendingCount, 1);
  assert.deepEqual(summary.pendingOpIds, ['op-2']);
  assert.equal(server.log.length, 0);
  // state() 摘要不含令牌明文
  assert.equal('token' in summary, false);
  assert.equal(summary.hasToken, false);
});

test('syncOnce：首次注册、占位 deviceId 改写、push/pull/heartbeat 契约与 token 头', async () => {
  const server = createFakeServer();
  server.cursor = 4;
  const storage = makeMemoryStorage();
  const { client } = makeClient(server, storage, { deviceName: '测试机', platform: 'test-os', appVersion: '6.56.0' });
  const enqueued = await client.enqueue({ entity: 'library', entityId: 'library:s1', fields: { favorite: true } });
  const op = enqueued.data.change;
  assert.equal(op.deviceId, 'dev-1');

  const result = await client.syncOnce();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.data.cursor, 4);
  assert.equal(result.data.pendingCount, 0);
  assert.equal(result.data.retryable, false);
  assert.equal(result.data.heartbeat, 'ok');
  assert.equal(result.data.snapshotUsed, false);

  assert.deepEqual(paths(server), [
    'POST /register',
    'POST /push',
    `GET /pull?since=0&limit=${SYNC_PULL_LIMIT}`,
    'POST /heartbeat',
  ]);
  const [register, push, pull, heartbeat] = server.log;
  assert.deepEqual(register.body, { deviceName: '测试机', platform: 'test-os', appVersion: '6.56.0', protocolVersion: '1.0' });
  assert.equal(register.token, null);
  // 注册响应前 op.deviceId 是占位值；注册后改写为服务端 deviceId，opId/fields 不变
  assert.equal(push.body.deviceId, 'srv-dev-1');
  assert.equal(push.body.ops.length, 1);
  assert.equal(push.body.ops[0].deviceId, 'srv-dev-1');
  assert.equal(push.body.ops[0].opId, op.opId);
  assert.deepEqual(push.body.ops[0].fields, { favorite: true });
  assert.equal(push.body.cursor, 0);
  assert.equal(push.body.protocolVersion, '1.0');
  assert.equal(push.token, server.token);
  assert.equal(push.headers.authorization, `Bearer ${server.token}`);
  assert.equal(pull.token, server.token);
  assert.equal(pull.headers.authorization, `Bearer ${server.token}`);
  assert.deepEqual(heartbeat.body, { protocolVersion: '1.0', deviceId: 'srv-dev-1', cursor: 4, appVersion: '6.56.0' });

  const summary = await client.state();
  assert.equal(summary.registered, true);
  assert.equal(summary.hasToken, true);
  assert.equal(summary.tokenInvalid, false);
  assert.equal(summary.deviceId, 'srv-dev-1');
  assert.equal(summary.cursor, 4);
  assert.equal(summary.ackCursor, 4);
  assert.equal(summary.registerServerCursor, 4);
  // 摘要与返回值不含 token 明文
  assert.equal(JSON.stringify(summary).includes(server.token), false);
  assert.equal(JSON.stringify(result).includes(server.token), false);
  // 原始 storage 中保存了 token（真实平台必须把该 storage 接入 SecureStore）
  const raw = storage.peek(syncStorageKey('default'));
  assert.equal(raw.token, server.token);
});

test('syncOnce：101 条待推分两批（50 + 50 + 1），按入队顺序推送且重复 opId 幂等', async () => {
  const server = createFakeServer();
  const storage = makeMemoryStorage();
  const { client } = makeClient(server, storage);
  await client.syncOnce();
  server.resetLog();
  const opIds = [];
  for (let i = 0; i < SYNC_PUSH_BATCH_SIZE * 2 + 1; i += 1) {
    const out = await client.enqueue({ entity: 'library', entityId: `library:s${i}`, fields: { favorite: true } });
    opIds.push(out.data.change.opId);
  }
  const result = await client.syncOnce();
  assert.equal(result.ok, true);
  const pushCalls = server.log.filter((entry) => entry.path === '/push');
  assert.equal(pushCalls.length, 3);
  assert.deepEqual(pushCalls.map((entry) => entry.body.ops.length), [50, 50, 1]);
  assert.deepEqual(pushCalls.flatMap((entry) => entry.body.ops.map((op) => op.opId)), opIds);
  assert.equal(result.data.pendingCount, 0);
});

test('push 回执处理：applied/ignored 移出；rejected VALIDATION_ERROR/UNSUPPORTED 进死信；其他拒绝保留可重试', async () => {
  const server = createFakeServer();
  const storage = makeMemoryStorage();
  const { client } = makeClient(server, storage);
  await client.syncOnce();
  const ops = [];
  for (let i = 0; i < 6; i += 1) {
    const out = await client.enqueue({ entity: 'library', entityId: `library:s${i}`, fields: { favorite: true } });
    ops.push(out.data.change.opId);
  }
  const [appliedOp, ignoredOp, invalidOp, unsupportedOp, limitedOp, missingOp] = ops;
  server.handler = (req) => {
    if (req.path !== '/push') return undefined;
    const receiptFor = {
      [appliedOp]: { opId: appliedOp, status: 'applied', dataVersion: 7 },
      [ignoredOp]: { opId: ignoredOp, status: 'ignored', dataVersion: 3, reason: 'STALE_FIELDS' },
      [invalidOp]: { opId: invalidOp, status: 'rejected', dataVersion: 7, code: 'VALIDATION_ERROR', message: '坏操作' },
      [unsupportedOp]: { opId: unsupportedOp, status: 'rejected', dataVersion: 7, code: 'UNSUPPORTED', message: '不支持' },
      [limitedOp]: { opId: limitedOp, status: 'rejected', dataVersion: 7, code: 'RATE_LIMITED', message: '限流' },
    };
    const results = req.body.ops.map((op) => receiptFor[op.opId]).filter(Boolean);
    return { status: 200, body: okBody({ results, cursor: 7 }) };
  };
  const result = await client.syncOnce();
  assert.equal(result.ok, true);
  assert.equal(result.data.retryable, true);
  // VALIDATION_ERROR 与 UNSUPPORTED 均进入死信；RATE_LIMITED 与缺失回执保留重试
  assert.equal(result.data.pendingCount, 2);
  assert.deepEqual((await client.pending()).map((op) => op.opId), [limitedOp, missingOp]);
  assert.equal(result.data.deadLetters.length, 2);
  assert.deepEqual(sortedStrings(result.data.deadLetters.map((item) => item.op.opId)), sortedStrings([invalidOp, unsupportedOp]));
  const deadByOp = Object.fromEntries(result.data.deadLetters.map((item) => [item.op.opId, item]));
  assert.equal(deadByOp[invalidOp].code, 'VALIDATION_ERROR');
  assert.equal(deadByOp[invalidOp].message, '坏操作');
  assert.equal(deadByOp[invalidOp].dataVersion, 7);
  assert.equal(deadByOp[invalidOp].rejectedAt, NOW);
  assert.equal((await client.state()).deadLetterCount, 2);
  // ignored 不算数据丢失，也不进死信
  assert.equal(deadByOp[ignoredOp], undefined);
  assert.equal(deadByOp[appliedOp], undefined);
});

test('push 409 CURSOR_EXPIRED：先快照 → rebasePending（丢弃墓碑前离线修改、活跃记录重基）→ 重推 → 拉取', async () => {
  const server = createFakeServer();
  const storage = makeMemoryStorage();
  const { client } = makeClient(server, storage);
  await client.syncOnce();
  const opY = (await client.enqueue({ entity: 'library', entityId: 'library:y', fields: { favorite: true }, baseVersion: 0 })).data.change.opId;
  const opZ = (await client.enqueue({ entity: 'library', entityId: 'library:z', fields: { followed: true }, baseVersion: 0 })).data.change.opId;
  server.resetLog();

  let pushCalls = 0;
  server.handler = (req) => {
    if (req.path === '/push') {
      pushCalls += 1;
      if (pushCalls === 1) {
        return { status: 409, body: errBody('CURSOR_EXPIRED', '游标已过期', { details: { snapshotRequired: true } }) };
      }
      return { status: 200, body: okBody({ results: req.body.ops.map((op) => ({ opId: op.opId, status: 'applied', dataVersion: 11 })), cursor: 11 }) };
    }
    if (req.path === '/snapshot') {
      return {
        status: 200,
        body: okBody({
          cursor: 10,
          protocol: { version: '1.0', minMajor: 1, maxMajor: 1 },
          records: [
            { entity: 'library', entityId: 'library:y', fields: { favorite: false }, dataVersion: 8, updatedAt: 1, deviceId: 'dev-x', tombstone: true, deletedAt: 2 },
            { entity: 'library', entityId: 'library:z', fields: { favorite: true }, dataVersion: 5, updatedAt: 1, deviceId: 'dev-x', tombstone: false },
          ],
        }),
      };
    }
    if (req.path.startsWith('/pull')) return { status: 200, body: okBody({ changes: [], cursor: 11, hasMore: false }) };
    if (req.path === '/heartbeat') return { status: 200, body: okBody({ cursor: 11, tombstonesReclaimed: 0 }) };
    return undefined;
  };

  const result = await client.syncOnce();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.data.snapshotUsed, true);
  assert.equal(result.data.pendingCount, 0);
  assert.equal(result.data.cursor, 11);
  assert.deepEqual(result.data.dropped, [{ opId: opY, reason: 'TOMBSTONED' }]);
  // applied = 快照记录；被丢弃的 y 不在待推队列
  assert.deepEqual(result.data.applied.map((record) => record.entityId), ['library:y', 'library:z']);
  assert.deepEqual(paths(server), [
    'POST /push',
    'GET /snapshot',
    'POST /push',
    `GET /pull?since=10&limit=${SYNC_PULL_LIMIT}`,
    'POST /heartbeat',
  ]);
  const secondPush = server.log[2];
  assert.equal(secondPush.body.ops.length, 1);
  assert.equal(secondPush.body.ops[0].opId, opZ);
  assert.equal(secondPush.body.ops[0].baseVersion, 5); // 活跃记录重基为快照版本
  assert.equal(secondPush.body.cursor, 10); // 重基后 ack 使用快照游标
  assert.equal(server.log[3].path.startsWith('/pull?since=10'), true);
  const summary = await client.state();
  assert.equal(summary.pendingCount, 0);
  assert.equal(summary.cursor, 11);
});

test('pull 分页（hasMore）循环拉取并在每页更新游标；拉取 409 时走快照', async () => {
  const server = createFakeServer();
  const storage = makeMemoryStorage();
  const { client } = makeClient(server, storage);
  await client.syncOnce();
  server.resetLog();
  const page1 = [
    { entity: 'library', entityId: 'library:a', fields: { favorite: true }, dataVersion: 1, updatedAt: 1, deviceId: 'dev-x', tombstone: false },
    { entity: 'library', entityId: 'library:b', fields: { favorite: true }, dataVersion: 2, updatedAt: 1, deviceId: 'dev-x', tombstone: false },
  ];
  const page2 = [{ entity: 'library', entityId: 'library:c', fields: { favorite: true }, dataVersion: 3, updatedAt: 1, deviceId: 'dev-x', tombstone: false }];
  server.handler = (req) => {
    if (req.path.startsWith('/pull')) {
      if (req.path.includes('since=0&')) return { status: 200, body: okBody({ changes: page1, cursor: 2, hasMore: true }) };
      if (req.path.includes('since=2&')) return { status: 200, body: okBody({ changes: page2, cursor: 3, hasMore: false }) };
      return { status: 400, body: errBody('VALIDATION_ERROR', 'unexpected since') };
    }
    return undefined;
  };
  const result = await client.syncOnce();
  assert.equal(result.ok, true);
  assert.deepEqual(result.data.applied.map((record) => record.entityId), ['library:a', 'library:b', 'library:c']);
  assert.equal(result.data.cursor, 3);
  assert.deepEqual(paths(server), [
    `GET /pull?since=0&limit=${SYNC_PULL_LIMIT}`,
    `GET /pull?since=2&limit=${SYNC_PULL_LIMIT}`,
    'POST /heartbeat',
  ]);

  // 拉取返回 409 → 快照 → 用快照游标继续拉取
  server.resetLog();
  server.handler = (req) => {
    if (req.path.startsWith('/pull')) {
      if (req.path.includes('since=3&')) return { status: 409, body: errBody('CURSOR_EXPIRED', '游标已过期', { details: { snapshotRequired: true } }) };
      return { status: 200, body: okBody({ changes: [], cursor: 20, hasMore: false }) };
    }
    if (req.path === '/snapshot') {
      return {
        status: 200,
        body: okBody({ cursor: 20, protocol: { version: '1.0', minMajor: 1, maxMajor: 1 }, records: [{ entity: 'library', entityId: 'library:z', fields: {}, dataVersion: 15, updatedAt: 1, deviceId: 'dev-x', tombstone: false }] }),
      };
    }
    return undefined;
  };
  const second = await client.syncOnce();
  assert.equal(second.ok, true);
  assert.equal(second.data.snapshotUsed, true);
  assert.equal(second.data.cursor, 20);
  assert.deepEqual(paths(server), [
    `GET /pull?since=3&limit=${SYNC_PULL_LIMIT}`,
    'GET /snapshot',
    `GET /pull?since=20&limit=${SYNC_PULL_LIMIT}`,
    'POST /heartbeat',
  ]);
});

test('令牌撤销（401/403）：AUTH_REQUIRED 非重试、停止写请求、保留 pending 与本地数据；显式 register 后恢复', async () => {
  const server = createFakeServer();
  const storage = makeMemoryStorage();
  const { client } = makeClient(server, storage);
  await client.syncOnce();
  await client.enqueue({ entity: 'library', entityId: 'library:s1', fields: { favorite: true } });
  const firstDevice = (await client.state()).deviceId;

  server.handler = () => ({ status: 401, body: errBody('AUTH_REQUIRED', '同步访问令牌无效') });
  server.resetLog();
  const revoked = await client.syncOnce();
  assert.equal(revoked.ok, false);
  assert.equal(revoked.error.code, 'AUTH_REQUIRED');
  assert.equal(revoked.error.retryable, false);
  let summary = await client.state();
  assert.equal(summary.tokenInvalid, true);
  assert.equal(summary.hasToken, false);
  assert.equal(summary.pendingCount, 1);
  assert.equal(summary.deviceId, firstDevice); // 设备身份保留
  assert.equal(server.log.length, 1);

  // 已标记失效：后续 syncOnce 不再发出任何网络请求
  server.resetLog();
  const again = await client.syncOnce();
  assert.equal(again.ok, false);
  assert.equal(again.error.code, 'AUTH_REQUIRED');
  assert.equal(again.error.retryable, false);
  assert.equal(server.log.length, 0);
  const snapshotAttempt = await client.pullSnapshot();
  assert.equal(snapshotAttempt.ok, false);
  assert.equal(snapshotAttempt.error.code, 'AUTH_REQUIRED');
  assert.equal(server.log.length, 0);

  // 本地离线入队继续可用（数据不丢）
  const local = await client.enqueue({ entity: 'library', entityId: 'library:s2', fields: { favorite: true } });
  assert.equal(local.ok, true);
  assert.equal(local.data.pendingCount, 2);

  // 403 同样视为令牌失效
  server.handler = () => ({ status: 403, body: errBody('PERMISSION_DENIED', '设备已被撤销') });
  await client.register();
  const forbidden = await client.syncOnce();
  assert.equal(forbidden.ok, false);
  assert.equal(forbidden.error.code, 'AUTH_REQUIRED');
  assert.equal((await client.state()).tokenInvalid, true);

  // 显式重新注册：新身份、pending 的 deviceId 改写、可继续同步
  server.handler = null;
  const reregistered = await client.register({ deviceName: '重注册' });
  assert.equal(reregistered.ok, true);
  assert.notEqual(reregistered.data.deviceId, firstDevice);
  summary = await client.state();
  assert.equal(summary.tokenInvalid, false);
  assert.equal(summary.hasToken, true);
  assert.equal(summary.pendingCount, 2);
  const pushResult = await client.syncOnce();
  assert.equal(pushResult.ok, true);
  assert.equal(pushResult.data.pendingCount, 0);
  const pushEntry = server.log.find((entry) => entry.path === '/push');
  assert.deepEqual(pushEntry.body.ops.map((op) => op.deviceId), [reregistered.data.deviceId, reregistered.data.deviceId]);
});

test('网络错误与 5xx 保留队列并返回可重试失败；心跳失败不回退已成功拉取', async () => {
  const server = createFakeServer();
  server.cursor = 5;
  const storage = makeMemoryStorage();
  const { client } = makeClient(server, storage);
  await client.syncOnce();
  await client.enqueue({ entity: 'library', entityId: 'library:s1', fields: { favorite: true } });

  // 传输层抛错（断网）
  server.throwOnRequest = true;
  const offline = await client.syncOnce();
  assert.equal(offline.ok, false);
  assert.equal(offline.error.code, 'NETWORK_ERROR');
  assert.equal(offline.error.retryable, true);
  assert.equal((await client.state()).pendingCount, 1);
  server.throwOnRequest = false;

  // 5xx
  server.handler = (req) => {
    if (req.path === '/push') return { status: 503, body: { ok: false, error: { code: 'INTERNAL', message: 'busy', retryable: true } } };
    return undefined;
  };
  const unavailable = await client.syncOnce();
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.error.retryable, true);
  assert.equal((await client.state()).pendingCount, 1);
  assert.equal((await client.state()).lastError.code, unavailable.error.code);

  // 心跳失败：本次同步仍成功，标记待重试
  server.handler = (req) => {
    if (req.path === '/heartbeat') throw new Error('heartbeat down');
    return undefined;
  };
  const okResult = await client.syncOnce();
  assert.equal(okResult.ok, true);
  assert.equal(okResult.data.pendingCount, 0);
  assert.equal(okResult.data.heartbeat, 'pending');
  assert.equal(okResult.data.heartbeatPending, true);
  assert.equal(okResult.data.cursor, 5);
  let summary = await client.state();
  assert.equal(summary.cursor, 5);
  assert.equal(summary.heartbeatPending, true);
  assert.equal(summary.ackCursor, 5); // 心跳未成功，ackCursor 未推进

  server.handler = null;
  const recovered = await client.syncOnce();
  assert.equal(recovered.ok, true);
  assert.equal(recovered.data.heartbeat, 'ok');
  summary = await client.state();
  assert.equal(summary.heartbeatPending, false);
  assert.equal(summary.ackCursor, 5);
});

test('协议不兼容（400 PROTOCOL_INCOMPATIBLE）：不可重试、不丢 pending、不标记令牌失效', async () => {
  const server = createFakeServer();
  const storage = makeMemoryStorage();
  const { client } = makeClient(server, storage);
  await client.syncOnce();
  await client.enqueue({ entity: 'library', entityId: 'library:s1', fields: { favorite: true } });
  server.handler = (req) => {
    if (req.path === '/push') return { status: 400, body: errBody('PROTOCOL_INCOMPATIBLE', '同步协议主版本不兼容') };
    return undefined;
  };
  const result = await client.syncOnce();
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'PROTOCOL_INCOMPATIBLE');
  assert.equal(result.error.retryable, false);
  const summary = await client.state();
  assert.equal(summary.pendingCount, 1);
  assert.equal(summary.tokenInvalid, false);
  assert.equal(summary.hasToken, true);
});

test('注册失败可重试，不留下半注册状态', async () => {
  const server = createFakeServer();
  const storage = makeMemoryStorage();
  const { client } = makeClient(server, storage);
  server.throwOnRequest = true;
  const failed = await client.syncOnce();
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, 'NETWORK_ERROR');
  assert.equal(failed.error.retryable, true);
  let summary = await client.state();
  assert.equal(summary.registered, false);
  assert.equal(summary.hasToken, false);
  assert.equal(summary.tokenInvalid, false);
  server.throwOnRequest = false;
  server.handler = (req) => {
    if (req.path === '/register') return { status: 400, body: errBody('PROTOCOL_INCOMPATIBLE', '不兼容') };
    return undefined;
  };
  const incompatible = await client.syncOnce();
  assert.equal(incompatible.ok, false);
  assert.equal(incompatible.error.code, 'PROTOCOL_INCOMPATIBLE');
  assert.equal(incompatible.error.retryable, false);
  server.handler = null;
  const okResult = await client.syncOnce();
  assert.equal(okResult.ok, true);
  summary = await client.state();
  assert.equal(summary.registered, true);
  assert.equal(summary.hasToken, true);
});

test('命名空间隔离与 reset：队列/游标/令牌按 namespace 分区存储，互不串号', async () => {
  const server = createFakeServer();
  const storage = makeMemoryStorage();
  const { client } = makeClient(server, storage, { namespace: 'alice' });
  await client.syncOnce();
  await client.enqueue({ entity: 'library', entityId: 'library:a1', fields: { favorite: true } });
  const aliceState = await client.state();
  assert.equal(aliceState.namespace, 'alice');
  assert.equal(aliceState.deviceId, 'srv-dev-1');
  assert.equal(aliceState.pendingCount, 1);

  const switched = await client.switchNamespace('bob');
  assert.equal(switched.ok, true);
  const bobEmpty = await client.state();
  assert.equal(bobEmpty.namespace, 'bob');
  assert.equal(bobEmpty.hasToken, false);
  assert.equal(bobEmpty.pendingCount, 0);
  assert.equal(bobEmpty.cursor, 0);
  assert.equal(bobEmpty.deviceId, null);
  await client.syncOnce();
  await client.enqueue({ entity: 'library', entityId: 'library:b1', fields: { followed: true } });
  const bobState = await client.state();
  assert.equal(bobState.deviceId, 'srv-dev-2');
  assert.notEqual(bobState.deviceId, aliceState.deviceId);
  assert.equal(bobState.pendingCount, 1);
  const aliceOpId = aliceState.pendingOpIds[0];
  assert.equal(aliceOpId, 'op-2');
  assert.deepEqual(bobState.pendingOpIds, ['op-4']);

  // 存储键按 namespace 分区
  assert.ok(storage.peek(syncStorageKey('alice')));
  assert.ok(storage.peek(syncStorageKey('bob')));
  assert.notEqual(storage.peek(syncStorageKey('alice')).token, storage.peek(syncStorageKey('bob')).token);
  assert.notEqual(syncStorageKey('alice'), syncStorageKey('bob'));

  // 切回 alice：只看到 alice 的队列与令牌
  await client.switchNamespace('alice');
  const back = await client.state();
  assert.equal(back.deviceId, 'srv-dev-1');
  assert.deepEqual(back.pendingOpIds, ['op-2']);
  assert.equal(back.hasToken, true);
  assert.equal(back.pendingCount, 1);

  // reset 只清当前 namespace
  const reset = await client.reset();
  assert.equal(reset.ok, true);
  const afterReset = await client.state();
  assert.equal(afterReset.hasToken, false);
  assert.equal(afterReset.pendingCount, 0);
  assert.equal(afterReset.cursor, 0);
  assert.equal(afterReset.deviceId, null);
  assert.equal(afterReset.localDeviceId, aliceState.localDeviceId); // 安装级占位 ID 保留
  const bobRaw = storage.peek(syncStorageKey('bob'));
  assert.equal(bobRaw.token, 'tok-secret-2-0123456789abcdef');
  assert.equal(bobRaw.pending.length, 1);

  // 新实例直接以 bob 启动：继承 bob 的令牌/队列
  const { client: bobClient } = makeClient(createFakeServer(), storage, { namespace: 'bob' });
  const bobLoaded = await bobClient.state();
  assert.equal(bobLoaded.hasToken, true);
  assert.deepEqual(bobLoaded.pendingOpIds, ['op-4']);
});

test('pullSnapshot()：强制快照并重基 pending，返回 dropped 与游标', async () => {
  const server = createFakeServer();
  const storage = makeMemoryStorage();
  const { client } = makeClient(server, storage);
  await client.syncOnce();
  const opDrop = (await client.enqueue({ entity: 'library', entityId: 'library:dead', fields: { favorite: true }, baseVersion: 2 })).data.change.opId;
  const opKeep = (await client.enqueue({ entity: 'library', entityId: 'library:alive', fields: { favorite: true }, baseVersion: 0 })).data.change.opId;
  server.handler = (req) => {
    if (req.path === '/snapshot') {
      return {
        status: 200,
        body: okBody({
          cursor: 12,
          protocol: { version: '1.0', minMajor: 1, maxMajor: 1 },
          records: [
            { entity: 'library', entityId: 'library:dead', fields: {}, dataVersion: 9, updatedAt: 1, deviceId: 'dev-x', tombstone: true, deletedAt: 1 },
            { entity: 'library', entityId: 'library:alive', fields: { favorite: false }, dataVersion: 7, updatedAt: 1, deviceId: 'dev-x', tombstone: false },
          ],
        }),
      };
    }
    return undefined;
  };
  const result = await client.pullSnapshot();
  assert.equal(result.ok, true);
  assert.equal(result.data.cursor, 12);
  assert.equal(result.data.records.length, 2);
  assert.deepEqual(result.data.dropped, [{ opId: opDrop, reason: 'TOMBSTONED' }]);
  assert.equal(result.data.pendingCount, 1);
  const pending = await client.pending();
  assert.equal(pending[0].opId, opKeep);
  assert.equal(pending[0].baseVersion, 7);
  assert.equal((await client.state()).cursor, 12);
});

test('参数与依赖校验：缺少 transport/storage 或非函数时钟外的注入项', () => {
  assert.throws(() => createSyncClient({ storage: makeMemoryStorage() }), TypeError);
  assert.throws(() => createSyncClient({ transport: { request() {} } }), TypeError);
  assert.throws(() => createSyncClient({ transport: { request() {} }, storage: {} }), TypeError);
});
