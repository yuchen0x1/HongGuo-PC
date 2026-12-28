// HongGuo Sync 客户端同步引擎（纯 ESM；不依赖 Node/浏览器全局或内置模块）。
// 规范来源：.local/analysis/wave1/CONTRACTS.md §3 与 docs/cross-platform-architecture.md §4.4。
//
// 设计要点：
// - 本地优先：所有写操作（enqueue）只落本地持久化队列，不依赖网络。
// - storage 由平台注入（真实平台应把含 token 的状态存到 SecureStore/Keystore/Keychain；
//   本引擎只调用 storage.get(key)/storage.set(key, value)，可同步或异步）。
// - 队列按 namespace 分区：storage key = `hongguo.sync.v1:<namespace>:state`，不同 namespace
//   的令牌、队列、游标、死信互不可见。
// - 推送幂等：opId 由客户端生成并在重试中保持不变；服务端按 opId 去重返回首次回执。
// - 游标过期（409 CURSOR_EXPIRED）：先取 /snapshot，再用 rebasePending 重基离线队列，
//   再推送重基后的队列并拉取；墓碑删除前（未观察删除）的离线修改被丢弃，不会复活记录。
// - 令牌撤销（401/403）：清空令牌并标记 tokenInvalid，停止后续网络请求，保留本地队列与数据，
//   返回 AUTH_REQUIRED（retryable:false）。重新注册需显式调用 register()。
import { ok, fail, ERROR_CODES, isOk } from '../result.mjs';
import { SYNC_PROTOCOL_VERSION, validateChange, isPlainObject } from './protocol.mjs';

export const SYNC_STORAGE_KEY_PREFIX = 'hongguo.sync.v1';
export const SYNC_PUSH_BATCH_SIZE = 50;
export const SYNC_PULL_LIMIT = 50;
export const RETRY_BASE_MS = 1000;
export const RETRY_MAX_MS = 60_000;
export const RETRY_JITTER_RATIO = 0.25;
export const MAX_DEAD_LETTERS = 200;
export const MAX_REBASE_ROUNDS = 4;

export function syncStorageKey(namespace) {
  return `${SYNC_STORAGE_KEY_PREFIX}:${namespace}:state`;
}

// ---------------------------------------------------------------------------
// 纯函数：重试退避
// retryDelay(attempt, { baseMs, maxMs, jitter, seed })：attempt 从 0 开始；指数退避 + 确定性抖动，
// 上限 maxMs（默认 60s）。同样的 (attempt, options) 在任何语言/平台都返回同样毫秒数。
// ---------------------------------------------------------------------------

function jitterFraction(seed, attempt) {
  let h = ((seed >>> 0) ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ ((attempt + 0x7f4a7c15) >>> 0), 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 0xffffffff;
}

export function retryDelay(attempt, options = {}) {
  const baseMs = Number.isFinite(options.baseMs) && options.baseMs > 0 ? options.baseMs : RETRY_BASE_MS;
  const maxMs = Number.isFinite(options.maxMs) && options.maxMs > 0 ? options.maxMs : RETRY_MAX_MS;
  const configuredJitter = Number.isFinite(options.jitter) && options.jitter >= 0 ? Math.min(1, options.jitter) : RETRY_JITTER_RATIO;
  const seed = Number.isFinite(options.seed) ? Math.floor(options.seed) : 0;
  const n = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  const cappedAttempt = Math.min(n, 30);
  const exp = Math.min(maxMs, baseMs * (2 ** cappedAttempt));
  const fraction = jitterFraction(seed, cappedAttempt);
  const delay = Math.round(exp + exp * configuredJitter * fraction);
  return Math.max(0, Math.min(Math.round(maxMs), delay));
}

// ---------------------------------------------------------------------------
// 纯函数：用快照重基离线队列
// rebasePending(pending, snapshot) → { pending: [...], dropped: [{ op, reason }] }
// 规则：
//   - 快照中没有该实体：
//       * baseVersion === 0：纯新建操作，保留（baseVersion 仍为 0）重推。
//       * baseVersion > 0：其所基于的版本已不在快照中（记录被删除且墓碑已被 GC 压缩），
//         删除前的离线修改不得复活记录 → 丢弃（reason='TOMBSTONED'）。
//   - 快照中实体为墓碑：
//       * 待推 op 也是墓碑（tombstone:true）：重基到墓碑版本后保留（服务端幂等忽略）。
//       * 待推 op 为非墓碑（修改/再添加）：只有 baseVersion >= 墓碑 dataVersion（已观察删除）才保留，
//         否则丢弃（reason='TOMBSTONED'）——删除前的离线修改不得复活记录。
//       * watch：清除（墓碑）后的重新观看还必须声明更高代际
//         （fields.generation >= 墓碑代际 + 1 且非清除意图），否则丢弃（reason='CLEARED_GENERATION'）。
//   - 快照中实体为活跃记录：baseVersion 更新为快照的 dataVersion，保留 opId/fields/updatedAt 等。
// 不修改入参；返回新对象。
// ---------------------------------------------------------------------------

export function rebasePending(pending, snapshot) {
  const list = Array.isArray(pending) ? pending : [];
  const records = Array.isArray(snapshot?.records) ? snapshot.records : [];
  const byEntityId = new Map();
  for (const record of records) {
    if (record && typeof record.entityId === 'string') byEntityId.set(record.entityId, record);
  }
  const kept = [];
  const dropped = [];
  for (const rawOp of list) {
    if (!isPlainObject(rawOp)) {
      dropped.push({ op: rawOp, reason: 'INVALID_OP' });
      continue;
    }
    const op = { ...rawOp, fields: isPlainObject(rawOp.fields) ? JSON.parse(JSON.stringify(rawOp.fields)) : rawOp.fields };
    const record = byEntityId.get(op.entityId);
    if (!record) {
      const basedOnExisting = Number.isInteger(op.baseVersion) && op.baseVersion > 0;
      if (basedOnExisting) {
        // 基线版本 > 0 却不在快照中：记录已被删除且墓碑已过保留期被 GC；旧离线修改不得复活记录。
        dropped.push({ op: rawOp, reason: 'TOMBSTONED' });
        continue;
      }
      op.baseVersion = 0;
      kept.push(op);
      continue;
    }
    const recordVersion = Number.isInteger(record.dataVersion) && record.dataVersion >= 0 ? record.dataVersion : 0;
    const observed = Number.isInteger(op.baseVersion) && op.baseVersion >= recordVersion;
    if (record.tombstone === true) {
      if (op.tombstone === true) {
        op.baseVersion = recordVersion;
        kept.push(op);
        continue;
      }
      if (!observed) {
        dropped.push({ op: rawOp, reason: 'TOMBSTONED' });
        continue;
      }
      if (op.entity === 'watch') {
        const currentGeneration = Number.isInteger(record.fields?.generation) ? record.fields.generation : 0;
        const opGeneration = Number.isInteger(op.fields?.generation) ? op.fields.generation : 0;
        if (opGeneration < currentGeneration + 1 || op.fields?.watched === false) {
          dropped.push({ op: rawOp, reason: 'CLEARED_GENERATION' });
          continue;
        }
      }
      op.baseVersion = recordVersion;
      kept.push(op);
      continue;
    }
    op.baseVersion = recordVersion;
    kept.push(op);
  }
  return { pending: kept, dropped };
}

// ---------------------------------------------------------------------------
// 客户端实例
// ---------------------------------------------------------------------------

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function nonNegIntOr(value, fallback) {
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

export function createSyncClient(options = {}) {
  const {
    transport,
    storage,
    clock = () => Date.now(),
    namespace: initialNamespace = 'default',
    protocolVersion = SYNC_PROTOCOL_VERSION,
    deviceId: initialDeviceId = null,
    deviceName = 'hongguo-client',
    platform = 'unknown',
    appVersion = '0.0.0',
    setupKey = '',
    generateId: injectedGenerateId,
  } = options;
  if (!transport || typeof transport.request !== 'function') throw new TypeError('createSyncClient 需要 transport.request');
  if (!storage || typeof storage.get !== 'function' || typeof storage.set !== 'function') {
    throw new TypeError('createSyncClient 需要 storage.get / storage.set');
  }

  let idSequence = 0;
  const generateId = typeof injectedGenerateId === 'function'
    ? injectedGenerateId
    : (prefix = 'id') => {
      idSequence += 1;
      return `${prefix}-${clock().toString(36)}-${idSequence.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    };

  let currentNamespace = typeof initialNamespace === 'string' && initialNamespace.trim() !== '' ? initialNamespace.trim() : 'default';
  let state = null;
  let lock = Promise.resolve();

  function withLock(task) {
    const run = lock.then(task, task);
    lock = run.then(() => {}, () => {});
    return run;
  }

  function freshState() {
    return {
      version: 1,
      namespace: currentNamespace,
      token: null,
      tokenInvalid: false,
      deviceId: null,
      localDeviceId: typeof initialDeviceId === 'string' && initialDeviceId !== '' ? initialDeviceId : generateId('dev'),
      registered: false,
      cursor: 0,
      ackCursor: 0,
      registerServerCursor: null,
      pending: [],
      deadLetters: [],
      heartbeatPending: false,
      lastSyncAt: null,
      lastError: null,
    };
  }

  function sanitizeLoaded(raw) {
    const base = freshState();
    if (!isPlainObject(raw)) return base;
    const merged = {
      ...base,
      token: typeof raw.token === 'string' && raw.token !== '' ? raw.token : null,
      tokenInvalid: raw.tokenInvalid === true,
      deviceId: typeof raw.deviceId === 'string' && raw.deviceId !== '' ? raw.deviceId : null,
      localDeviceId: typeof raw.localDeviceId === 'string' && raw.localDeviceId !== '' ? raw.localDeviceId : base.localDeviceId,
      registered: raw.registered === true,
      cursor: nonNegIntOr(raw.cursor, 0),
      ackCursor: nonNegIntOr(raw.ackCursor, 0),
      registerServerCursor: Number.isInteger(raw.registerServerCursor) ? raw.registerServerCursor : null,
      pending: Array.isArray(raw.pending) ? raw.pending.filter((item) => isPlainObject(item)) : [],
      deadLetters: Array.isArray(raw.deadLetters) ? raw.deadLetters.filter((item) => isPlainObject(item)).slice(-MAX_DEAD_LETTERS) : [],
      heartbeatPending: raw.heartbeatPending === true,
      lastSyncAt: Number.isFinite(raw.lastSyncAt) ? raw.lastSyncAt : null,
      lastError: isPlainObject(raw.lastError) && typeof raw.lastError.code === 'string' ? raw.lastError : null,
    };
    merged.namespace = currentNamespace;
    return merged;
  }

  async function ensureLoaded() {
    if (state) return state;
    let raw = null;
    try {
      raw = await storage.get(syncStorageKey(currentNamespace));
    } catch {
      raw = null;
    }
    if (isPlainObject(raw)) {
      state = sanitizeLoaded(raw);
    } else {
      state = freshState();
      await persist();
    }
    return state;
  }

  async function persist() {
    await storage.set(syncStorageKey(currentNamespace), cloneJson(state));
  }

  async function callTransport({ method, path, body, token }) {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    const request = { method, path, body, token: token || null, headers };
    try {
      const response = await transport.request(request);
      if (!response || typeof response !== 'object') return { status: 0, body: null, transportError: true };
      return { status: Number.isInteger(response.status) ? response.status : 0, body: response.body, transportError: false };
    } catch {
      return { status: 0, body: null, transportError: true };
    }
  }

  function failureOf(response, fallbackCode) {
    if (response.transportError) {
      return fail(ERROR_CODES.NETWORK_ERROR, '无法连接同步服务', { retryable: true });
    }
    const body = response.body;
    if (body && body.ok === false && body.error && typeof body.error.code === 'string') {
      return fail(body.error.code, body.error.message, { retryable: body.error.retryable === true, details: body.error.details });
    }
    if (response.status >= 500) return fail(ERROR_CODES.UPSTREAM_ERROR, '同步服务暂时不可用', { retryable: true });
    return fail(fallbackCode || ERROR_CODES.INTERNAL, '同步服务返回了无法识别的响应', {
      retryable: response.status === 0 || response.status === 429 || response.status === 408,
    });
  }

  function responseCode(response) {
    const body = response.body;
    return body && body.ok === false && body.error && typeof body.error.code === 'string' ? body.error.code : '';
  }

  function isAuthFailure(response) {
    if (response.status === 401 || response.status === 403) return true;
    const code = responseCode(response);
    return code === ERROR_CODES.AUTH_REQUIRED || code === ERROR_CODES.PERMISSION_DENIED;
  }

  function isCursorExpired(response) {
    return response.status === 409 || responseCode(response) === ERROR_CODES.CURSOR_EXPIRED;
  }

  function markAuthInvalid() {
    state.token = null;
    state.tokenInvalid = true;
    state.heartbeatPending = false;
  }

  function currentDeviceId() {
    return state.deviceId || state.localDeviceId;
  }

  function summarize() {
    return {
      namespace: currentNamespace,
      registered: state.registered,
      hasToken: typeof state.token === 'string' && state.token.length > 0,
      tokenInvalid: state.tokenInvalid,
      deviceId: state.deviceId,
      localDeviceId: state.localDeviceId,
      cursor: state.cursor,
      ackCursor: state.ackCursor,
      registerServerCursor: state.registerServerCursor,
      pendingCount: state.pending.length,
      pendingOpIds: state.pending.map((op) => op.opId),
      deadLetterCount: state.deadLetters.length,
      deadLetters: cloneJson(state.deadLetters),
      heartbeatPending: state.heartbeatPending,
      lastSyncAt: state.lastSyncAt,
      lastError: state.lastError ? { ...state.lastError } : null,
    };
  }

  // -------------------------------------------------------------------------
  // register
  // -------------------------------------------------------------------------

  async function registerLocked(overrides = {}) {
    await ensureLoaded();
    const body = {
      deviceName: overrides.deviceName ?? deviceName,
      platform: overrides.platform ?? platform,
      appVersion: overrides.appVersion ?? appVersion,
      protocolVersion: overrides.protocolVersion ?? protocolVersion,
    };
    const key = overrides.setupKey ?? setupKey;
    if (key) body.setupKey = key;
    const response = await callTransport({ method: 'POST', path: '/register', body });
    if (response.transportError) return fail(ERROR_CODES.NETWORK_ERROR, '无法连接同步服务', { retryable: true });
    if (!(response.body && response.body.ok === true) || ![200, 201].includes(response.status)) {
      return failureOf(response, ERROR_CODES.INTERNAL);
    }
    const data = response.body.data || {};
    if (typeof data.deviceId !== 'string' || data.deviceId === '' || typeof data.token !== 'string' || data.token === '') {
      return fail(ERROR_CODES.INTERNAL, '注册响应缺少设备标识或令牌', { retryable: false });
    }
    const previousDeviceId = state.deviceId;
    state.token = data.token;
    state.deviceId = data.deviceId;
    state.tokenInvalid = false;
    state.registered = true;
    state.cursor = 0;
    state.ackCursor = 0;
    state.registerServerCursor = Number.isInteger(data.cursor) && data.cursor >= 0 ? data.cursor : null;
    state.heartbeatPending = false;
    state.lastError = null;
    if (previousDeviceId !== state.deviceId) {
      // 注册前离线入队（或旧身份入队）的变更：deviceId 改写为服务端分配的新身份，opId 保持不变。
      state.pending = state.pending.map((op) => ({ ...op, deviceId: state.deviceId }));
    }
    await persist();
    return ok({ deviceId: state.deviceId, cursor: state.cursor, serverCursor: state.registerServerCursor });
  }

  // -------------------------------------------------------------------------
  // push / pull / snapshot / heartbeat
  // -------------------------------------------------------------------------

  async function pushPendingLocked() {
    let retryablePending = false;
    while (state.pending.length > 0) {
      const batch = state.pending.slice(0, SYNC_PUSH_BATCH_SIZE);
      const response = await callTransport({
        method: 'POST',
        path: '/push',
        token: state.token,
        body: { protocolVersion, deviceId: state.deviceId, ops: batch, cursor: state.cursor },
      });
      if (response.transportError) {
        return { failure: fail(ERROR_CODES.NETWORK_ERROR, '推送变更失败：网络不可用', { retryable: true, details: { pendingCount: state.pending.length } }) };
      }
      if (isAuthFailure(response)) {
        markAuthInvalid();
        await persist();
        return { failure: fail(ERROR_CODES.AUTH_REQUIRED, '同步令牌已失效或被撤销', { retryable: false, details: { pendingCount: state.pending.length } }) };
      }
      if (isCursorExpired(response)) return { expired: true };
      if (!(response.body && response.body.ok === true)) return { failure: failureOf(response, ERROR_CODES.INTERNAL) };

      const results = Array.isArray(response.body.data?.results) ? response.body.data.results : [];
      const receiptByOpId = new Map();
      for (const receipt of results) {
        if (receipt && typeof receipt.opId === 'string') receiptByOpId.set(receipt.opId, receipt);
      }
      const now = clock();
      const remaining = [];
      let keptInBatch = 0;
      for (const op of batch) {
        const receipt = receiptByOpId.get(op.opId);
        if (!receipt) {
          remaining.push(op);
          keptInBatch += 1;
          retryablePending = true;
          continue;
        }
        const status = receipt.status;
        if (status === 'applied' || status === 'ignored' || status === 'duplicate') {
          // 已确认：移出 pending（ignored 为确定性败者，不算数据丢失）。
          continue;
        }
        if (status === 'rejected') {
          const code = typeof receipt.code === 'string' && receipt.code !== '' ? receipt.code : ERROR_CODES.INTERNAL;
          if (code === ERROR_CODES.VALIDATION_ERROR || code === ERROR_CODES.UNSUPPORTED) {
            state.deadLetters.push({
              op: cloneJson(op),
              code,
              message: typeof receipt.message === 'string' ? receipt.message : '',
              dataVersion: Number.isInteger(receipt.dataVersion) ? receipt.dataVersion : null,
              rejectedAt: now,
            });
            if (state.deadLetters.length > MAX_DEAD_LETTERS) state.deadLetters.splice(0, state.deadLetters.length - MAX_DEAD_LETTERS);
            continue;
          }
          // 其他拒绝码按可重试处理：保留在队列中等待人工/下次重试。
          remaining.push(op);
          keptInBatch += 1;
          retryablePending = true;
          continue;
        }
        remaining.push(op);
        keptInBatch += 1;
        retryablePending = true;
      }
      state.pending = remaining.concat(state.pending.slice(batch.length));
      await persist();
      if (keptInBatch > 0) break; // 本批有未确认操作：停止后续批次，保持队列顺序
    }
    return { retryablePending };
  }

  async function pullAllLocked(applied) {
    for (let page = 0; page < 500; page += 1) {
      const response = await callTransport({
        method: 'GET',
        path: `/pull?since=${state.cursor}&limit=${SYNC_PULL_LIMIT}`,
        token: state.token,
      });
      if (response.transportError) {
        return { failure: fail(ERROR_CODES.NETWORK_ERROR, '拉取变更失败：网络不可用', { retryable: true, details: { cursor: state.cursor } }) };
      }
      if (isAuthFailure(response)) {
        markAuthInvalid();
        await persist();
        return { failure: fail(ERROR_CODES.AUTH_REQUIRED, '同步令牌已失效或被撤销', { retryable: false, details: { cursor: state.cursor } }) };
      }
      if (isCursorExpired(response)) return { expired: true };
      if (!(response.body && response.body.ok === true)) return { failure: failureOf(response, ERROR_CODES.INTERNAL) };

      const data = response.body.data || {};
      const changes = Array.isArray(data.changes) ? data.changes : [];
      for (const change of changes) applied.push(change);
      const nextCursor = Number.isInteger(data.cursor) && data.cursor >= 0 ? data.cursor : state.cursor;
      const advanced = nextCursor > state.cursor;
      state.cursor = Math.max(state.cursor, nextCursor);
      await persist();
      if (data.hasMore === true) {
        if (!advanced) return { failure: fail(ERROR_CODES.INTERNAL, '同步服务分页游标未前进', { retryable: true }) };
        continue;
      }
      return {};
    }
    return { failure: fail(ERROR_CODES.INTERNAL, '同步拉取分页数量异常', { retryable: true }) };
  }

  async function snapshotLocked(applied, dropped) {
    const response = await callTransport({ method: 'GET', path: '/snapshot', token: state.token });
    if (response.transportError) {
      return { failure: fail(ERROR_CODES.NETWORK_ERROR, '获取同步快照失败：网络不可用', { retryable: true, details: { cursor: state.cursor } }) };
    }
    if (isAuthFailure(response)) {
      markAuthInvalid();
      await persist();
      return { failure: fail(ERROR_CODES.AUTH_REQUIRED, '同步令牌已失效或被撤销', { retryable: false }) };
    }
    if (!(response.body && response.body.ok === true)) return { failure: failureOf(response, ERROR_CODES.INTERNAL) };
    const data = response.body.data || {};
    const records = Array.isArray(data.records) ? data.records : [];
    const snapshotCursor = nonNegIntOr(data.cursor, 0);
    const rebased = rebasePending(state.pending, { cursor: snapshotCursor, records });
    for (const item of rebased.dropped) dropped.push(item);
    state.pending = rebased.pending;
    state.cursor = snapshotCursor;
    for (const record of records) applied.push(record);
    await persist();
    return { records, cursor: snapshotCursor };
  }

  async function heartbeatLocked() {
    const response = await callTransport({
      method: 'POST',
      path: '/heartbeat',
      token: state.token,
      body: { protocolVersion, deviceId: state.deviceId, cursor: state.cursor, appVersion },
    });
    if (response.transportError) {
      state.heartbeatPending = true;
      return { ok: false, retryable: true };
    }
    if (isAuthFailure(response)) {
      markAuthInvalid();
      return { ok: false, authInvalid: true };
    }
    if (response.body && response.body.ok === true) {
      state.heartbeatPending = false;
      state.ackCursor = Math.max(state.ackCursor, state.cursor);
      return { ok: true };
    }
    state.heartbeatPending = true;
    return { ok: false, retryable: response.status >= 500 || response.status === 429 || response.status === 408 };
  }

  // -------------------------------------------------------------------------
  // 公开方法（全部经锁串行化）
  // -------------------------------------------------------------------------

  async function enqueueLocked(input) {
    await ensureLoaded();
    if (!isPlainObject(input)) {
      return fail(ERROR_CODES.VALIDATION_ERROR, '入队变更必须为对象', { retryable: false, details: { errors: ['CHANGE_NOT_OBJECT'] } });
    }
    let change;
    try {
      change = {
        protocolVersion: input.protocolVersion === undefined ? protocolVersion : input.protocolVersion,
        opId: input.opId === undefined ? generateId('op') : input.opId,
        entity: input.entity,
        entityId: input.entityId,
        fields: input.fields === undefined ? {} : cloneJson(input.fields),
        baseVersion: input.baseVersion === undefined ? 0 : input.baseVersion,
        updatedAt: input.updatedAt === undefined ? clock() : input.updatedAt,
        deviceId: input.deviceId === undefined || input.deviceId === null || input.deviceId === '' ? currentDeviceId() : input.deviceId,
        tombstone: input.tombstone === undefined ? false : input.tombstone,
      };
    } catch {
      return fail(ERROR_CODES.VALIDATION_ERROR, '入队变更无法序列化', { retryable: false, details: { errors: ['CHANGE_NOT_SERIALIZABLE'] } });
    }
    // dataVersion 由服务端分配：客户端载荷携带即拒绝（即使值为 undefined 也保持缺省语义）。
    if (input.dataVersion !== undefined) change.dataVersion = input.dataVersion;
    const check = validateChange(change);
    if (!check.valid) {
      return fail(ERROR_CODES.VALIDATION_ERROR, '变更未通过校验', { retryable: false, details: { errors: check.errors } });
    }
    const existing = state.pending.find((op) => op.opId === change.opId);
    if (existing) {
      return ok({ change: cloneJson(existing), pendingCount: state.pending.length, duplicate: true });
    }
    state.pending.push(change);
    await persist();
    return ok({ change: cloneJson(change), pendingCount: state.pending.length });
  }

  async function syncOnceLocked() {
    await ensureLoaded();
    if (!state.token || !state.deviceId) {
      if (state.tokenInvalid) {
        return fail(ERROR_CODES.AUTH_REQUIRED, '同步令牌已失效，需要重新注册或登录', { retryable: false });
      }
      const registered = await registerLocked({});
      if (!isOk(registered)) {
        state.lastError = { code: registered.error.code, message: registered.error.message, retryable: registered.error.retryable === true };
        await persist();
        return registered;
      }
    }

    const applied = [];
    const dropped = [];
    let snapshotUsed = false;
    let completed = false;
    let lastFailure = null;

    for (let round = 0; round <= MAX_REBASE_ROUNDS; round += 1) {
      const pushed = await pushPendingLocked();
      if (pushed.failure) {
        lastFailure = pushed.failure;
        break;
      }
      if (pushed.expired) {
        const snap = await snapshotLocked(applied, dropped);
        if (snap.failure) {
          lastFailure = snap.failure;
          break;
        }
        snapshotUsed = true;
        continue;
      }
      const pulled = await pullAllLocked(applied);
      if (pulled.failure) {
        lastFailure = pulled.failure;
        break;
      }
      if (pulled.expired) {
        const snap = await snapshotLocked(applied, dropped);
        if (snap.failure) {
          lastFailure = snap.failure;
          break;
        }
        snapshotUsed = true;
        continue;
      }
      completed = true;
      break;
    }

    if (!completed) {
      const failure = lastFailure || fail(ERROR_CODES.CONFLICT, '同步游标反复过期，已超过最大重基次数', { retryable: true });
      state.lastError = { code: failure.error.code, message: failure.error.message, retryable: failure.error.retryable === true };
      await persist();
      return failure;
    }

    // 心跳仅上报确认游标；失败不回退本次已成功拉取的数据。
    const heartbeat = await heartbeatLocked();
    state.lastSyncAt = clock();
    state.lastError = null;
    await persist();

    const pendingCount = state.pending.length;
    const data = {
      applied,
      cursor: state.cursor,
      pendingCount,
      retryable: pendingCount > 0,
      snapshotUsed,
      heartbeat: heartbeat.ok ? 'ok' : (heartbeat.authInvalid ? 'auth_invalid' : 'pending'),
    };
    if (dropped.length > 0) {
      data.dropped = dropped.map((item) => ({ opId: typeof item.op?.opId === 'string' ? item.op.opId : null, reason: item.reason }));
    }
    if (state.deadLetters.length > 0) data.deadLetters = cloneJson(state.deadLetters);
    if (state.heartbeatPending) data.heartbeatPending = true;
    if (heartbeat.authInvalid) data.tokenInvalid = true;
    return ok(data);
  }

  async function pullSnapshotLocked() {
    await ensureLoaded();
    if (!state.token || !state.deviceId) {
      if (state.tokenInvalid) return fail(ERROR_CODES.AUTH_REQUIRED, '同步令牌已失效，需要重新注册或登录', { retryable: false });
      const registered = await registerLocked({});
      if (!isOk(registered)) return registered;
    }
    const applied = [];
    const dropped = [];
    const snap = await snapshotLocked(applied, dropped);
    if (snap.failure) {
      state.lastError = { code: snap.failure.error.code, message: snap.failure.error.message, retryable: snap.failure.error.retryable === true };
      await persist();
      return snap.failure;
    }
    state.lastError = null;
    await persist();
    return ok({
      cursor: state.cursor,
      records: snap.records,
      dropped: dropped.map((item) => ({ opId: typeof item.op?.opId === 'string' ? item.op.opId : null, reason: item.reason })),
      pendingCount: state.pending.length,
    });
  }

  async function resetLocked() {
    await ensureLoaded();
    const localDeviceId = state.localDeviceId;
    state = freshState();
    state.localDeviceId = localDeviceId;
    await persist();
    return ok(summarize());
  }

  async function switchNamespaceLocked(next) {
    const ns = typeof next === 'string' && next.trim() !== '' ? next.trim() : 'default';
    currentNamespace = ns;
    state = null;
    await ensureLoaded();
    return ok(summarize());
  }

  async function stateLocked() {
    await ensureLoaded();
    return summarize();
  }

  async function pendingLocked() {
    await ensureLoaded();
    return cloneJson(state.pending);
  }

  return {
    enqueue: (input) => withLock(() => enqueueLocked(input)),
    syncOnce: () => withLock(() => syncOnceLocked()),
    pullSnapshot: () => withLock(() => pullSnapshotLocked()),
    register: (overrides) => withLock(() => registerLocked(overrides || {})),
    reset: () => withLock(() => resetLocked()),
    switchNamespace: (namespace) => withLock(() => switchNamespaceLocked(namespace)),
    state: () => withLock(() => stateLocked()),
    pending: () => withLock(() => pendingLocked()),
    retryDelay: (attempt, retryOptions) => retryDelay(attempt, retryOptions),
  };
}
