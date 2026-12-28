// HongGuo Sync 服务端（Node ESM）。
// 契约：.local/analysis/wave1/CONTRACTS.md §3/§4；设计：docs/cross-platform-architecture.md §4。
//
// 特性：
// - 单命名空间单用户实例（OWNER 隐式），状态落盘 <dataDir>/state.json（临时文件 + rename 原子写，进程内串行）。
// - 注册发放 deviceId（UUID）与 32 字节随机 hex 令牌；服务端只保存 sha256(token)，令牌明文只在注册响应出现一次。
// - 冲突合并复用纯模块 src/core/sync/conflict.mjs；服务端只负责认证、版本分配、幂等回执、持久化与墓碑 GC。
// - 幂等：opId → 首次回执缓存；重复推送直接返回首次回执，不改变状态、不消耗版本。
// - 墓碑 GC（reclaimTombstones）双条件（CONTRACTS §4 末条）：
//     (1) 自服务端确认删除（记录 deletedAt）起已满 tombstoneRetentionMs（默认 180 天）；
//     (2) 全部“活跃设备”的 ackCursor >= 墓碑 dataVersion。
//   “活跃设备”= 所有未撤销（revokedAt == null）的设备，无论其 lastSeenAt 有多旧——绝不按最后在线时间
//   静默移除设备来提前回收（架构 §4.2）。activeWindowMs 仅作为部署配置保留（供运维统计/告警扩展），
//   本轮不参与回收判定。设备只有被显式 /devices/revoke 后才不计入活跃设备。
//   回收后推进 compactionFloor = max(compactionFloor, 被回收记录 dataVersion + 1)，并保持
//   cursor >= compactionFloor（压缩水位本身就是有效游标，pull/snapshot 均可从该处继续）。
// - pull 载荷不含内部字段 fieldMeta / lastOpId；仅含 entity/entityId/fields/dataVersion/updatedAt/
//   deviceId/tombstone，以及墓碑记录的 deletedAt。
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ok, fail, ERROR_CODES } from '../../src/core/result.mjs';
import {
  SYNC_PROTOCOL_VERSION,
  negotiateProtocol,
  validateChange,
  isPlainObject,
} from '../../src/core/sync/protocol.mjs';
import { resolveChange } from '../../src/core/sync/conflict.mjs';

const SERVER_PEER = Object.freeze({ version: SYNC_PROTOCOL_VERSION, minMajor: 1, maxMajor: 1 });
const CLIENT_PEER = Object.freeze({ minMajor: 1, maxMajor: 1, version: SYNC_PROTOCOL_VERSION });
const STATE_SCHEMA_VERSION = 1;
const MAX_OPS_PER_PUSH = 200;
const DEFAULT_PULL_LIMIT = 50;
const HARD_PULL_LIMIT = 1000;
const MAX_OP_RECEIPTS = 20000;
const MAX_BODY_LABEL = 120;
const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

// 同步短暂等待（不阻塞事件循环以外的异步任务；persist 在进程内串行队列中同步执行）。
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // 无 SharedArrayBuffer 的环境：不等待直接下一轮重试。
  }
}

function sha256Hex(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

// 恒定时间比较（先各自 sha256 成等长摘要，避免长度差异泄露时序信息）。
function safeEqualText(expected, provided) {
  const ha = createHash('sha256').update(String(expected), 'utf8').digest();
  const hb = createHash('sha256').update(String(provided), 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function sanitizeLabel(value, fallback, maxLength) {
  if (typeof value !== 'string') return fallback;
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maxLength);
  return text === '' ? fallback : text;
}

function isRevoked(device) {
  return device.revokedAt !== null && device.revokedAt !== undefined;
}

function publicDevice(device) {
  return {
    deviceId: device.deviceId,
    name: device.name,
    platform: device.platform,
    appVersion: device.appVersion,
    createdAt: device.createdAt,
    lastSeenAt: device.lastSeenAt,
    ackCursor: device.ackCursor,
    revokedAt: device.revokedAt === undefined ? null : device.revokedAt,
  };
}

function toPublicRecord(record) {
  const out = {
    entity: record.entity,
    entityId: record.entityId,
    fields: clone(record.fields ?? {}),
    dataVersion: record.dataVersion,
    updatedAt: record.updatedAt,
    deviceId: record.deviceId,
    tombstone: record.tombstone === true,
  };
  if (out.tombstone && Number.isFinite(record.deletedAt)) out.deletedAt = record.deletedAt;
  return out;
}

function normalizeDeviceRecord(raw) {
  return {
    deviceId: typeof raw.deviceId === 'string' ? raw.deviceId : '',
    name: typeof raw.name === 'string' ? raw.name : '未命名设备',
    platform: typeof raw.platform === 'string' ? raw.platform : 'unknown',
    appVersion: typeof raw.appVersion === 'string' ? raw.appVersion : '0.0.0',
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : 0,
    lastSeenAt: Number.isFinite(raw.lastSeenAt) ? raw.lastSeenAt : 0,
    ackCursor: Number.isInteger(raw.ackCursor) && raw.ackCursor >= 0 ? raw.ackCursor : 0,
    revokedAt: Number.isFinite(raw.revokedAt) ? raw.revokedAt : null,
    tokenHash: typeof raw.tokenHash === 'string' ? raw.tokenHash : '',
  };
}

function createInitialState() {
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    protocolVersion: SYNC_PROTOCOL_VERSION,
    cursor: 0,
    compactionFloor: 0,
    devices: new Map(),
    records: new Map(),
    opReceipts: new Map(),
  };
}

function serializeState(state) {
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    protocolVersion: SYNC_PROTOCOL_VERSION,
    cursor: state.cursor,
    compactionFloor: state.compactionFloor,
    devices: Object.fromEntries(state.devices),
    records: Object.fromEntries(state.records),
    opReceipts: Object.fromEntries(state.opReceipts),
  };
}

function deserializeState(raw) {
  if (!isPlainObject(raw)) throw new Error('state.json 根节点不是对象');
  const state = createInitialState();
  state.cursor = Number.isInteger(raw.cursor) && raw.cursor >= 0 ? raw.cursor : 0;
  state.compactionFloor = Number.isInteger(raw.compactionFloor) && raw.compactionFloor >= 0 ? raw.compactionFloor : 0;
  if (state.compactionFloor > state.cursor) state.cursor = state.compactionFloor;
  if (isPlainObject(raw.devices)) {
    for (const [deviceId, device] of Object.entries(raw.devices)) {
      if (!isPlainObject(device)) continue;
      const normalized = normalizeDeviceRecord(device);
      if (normalized.deviceId === '') normalized.deviceId = deviceId;
      state.devices.set(deviceId, normalized);
    }
  }
  if (isPlainObject(raw.records)) {
    for (const [entityId, record] of Object.entries(raw.records)) {
      if (!isPlainObject(record)) continue;
      const cloned = clone(record);
      if (typeof cloned.entityId !== 'string') cloned.entityId = entityId;
      state.records.set(entityId, cloned);
    }
  }
  if (isPlainObject(raw.opReceipts)) {
    for (const [opId, receipt] of Object.entries(raw.opReceipts)) {
      if (isPlainObject(receipt)) state.opReceipts.set(opId, clone(receipt));
    }
  }
  return state;
}

function decodeQueryComponent(value) {
  try {
    return decodeURIComponent(String(value).replace(/\+/g, ' '));
  } catch {
    return String(value);
  }
}

function parseQueryString(qs) {
  const out = {};
  if (typeof qs !== 'string' || qs === '') return out;
  for (const part of qs.split('&')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    const key = decodeQueryComponent(eq >= 0 ? part.slice(0, eq) : part);
    const value = eq >= 0 ? decodeQueryComponent(part.slice(eq + 1)) : '';
    if (key === '' || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (!Object.prototype.hasOwnProperty.call(out, key)) out[key] = value;
  }
  return out;
}

function normalizeQuery(query) {
  const out = {};
  if (!isPlainObject(query)) return out;
  for (const key of Object.keys(query)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const value = Array.isArray(query[key]) ? query[key][query[key].length - 1] : query[key];
    if (value === undefined || value === null) continue;
    Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
  }
  return out;
}

function normalizeHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== 'object') return out;
  for (const key of Object.keys(headers)) {
    const value = headers[key];
    if (value === undefined || value === null) continue;
    const lower = String(key).toLowerCase();
    const first = Array.isArray(value) ? value[0] : value;
    Object.defineProperty(out, lower, { value: typeof first === 'string' ? first : String(first), enumerable: true, writable: true, configurable: true });
  }
  return out;
}

function parseNonNegInt(value) {
  if (typeof value === 'number') return Number.isInteger(value) && value >= 0 && Number.isSafeInteger(value) ? value : null;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!/^\d{1,15}$/.test(text)) return null;
    const n = Number(text);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

export function createSyncService(options = {}) {
  const {
    dataDir,
    clock = () => Date.now(),
    setupKey = '',
    tombstoneRetentionMs = 180 * 24 * 3600 * 1000,
    activeWindowMs = 30 * 24 * 3600 * 1000,
    maxPullLimit = 200,
  } = options;
  if (typeof dataDir !== 'string' || dataDir.trim() === '') throw new TypeError('createSyncService 需要 dataDir');
  if (typeof clock !== 'function') throw new TypeError('createSyncService 的 clock 必须是函数');

  const baseDir = path.resolve(dataDir);
  fs.mkdirSync(baseDir, { recursive: true });
  const statePath = path.join(baseDir, 'state.json');
  const retentionMs = Number.isFinite(tombstoneRetentionMs) && tombstoneRetentionMs >= 0 ? tombstoneRetentionMs : 180 * 24 * 3600 * 1000;
  // activeWindowMs 仅作为部署配置保留（供运维统计/告警扩展），明确不参与墓碑回收判定，
  // 避免因设备长期离线而被静默移除导致提前回收。
  const activeWindow = Number.isFinite(activeWindowMs) && activeWindowMs > 0 ? activeWindowMs : 30 * 24 * 3600 * 1000;
  const pullLimitCap = Number.isInteger(maxPullLimit) && maxPullLimit > 0 ? Math.min(maxPullLimit, HARD_PULL_LIMIT) : 200;
  if (activeWindow <= 0) throw new RangeError('activeWindowMs 必须为正数');

  let state;
  if (fs.existsSync(statePath)) {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    } catch (error) {
      throw new Error(`同步状态文件损坏，无法解析：${statePath}`);
    }
    state = deserializeState(raw);
  } else {
    state = createInitialState();
  }

  let writeSequence = 0;
  let closed = false;
  let queue = Promise.resolve();

  function persist() {
    const tmpPath = `${statePath}.${process.pid}.${(writeSequence += 1)}.tmp`;
    const text = JSON.stringify(serializeState(state));
    fs.writeFileSync(tmpPath, text, 'utf8');
    // rename 覆盖在 Windows 上可能因杀毒/索引器/同步盘短暂持有目标文件句柄而报 EPERM/EACCES/EBUSY：
    // 有限次同步退避重试；仍失败则退化为原地覆盖写（写完删除临时文件），避免把已成功的内存状态误报为 500。
    let renameError = null;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      try {
        fs.renameSync(tmpPath, statePath);
        return;
      } catch (error) {
        renameError = error;
        if (!RENAME_RETRY_CODES.has(error && error.code)) break;
        sleepSync(3 + attempt * 4);
      }
    }
    try {
      fs.writeFileSync(statePath, text, 'utf8');
    } catch {
      throw renameError;
    }
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // 临时文件清理失败不影响状态已落盘。
    }
  }

  function checkProtocol(protocolVersion) {
    if (typeof protocolVersion !== 'string' || protocolVersion.trim() === '') {
      return { error: { status: 400, body: fail(ERROR_CODES.VALIDATION_ERROR, '缺少 protocolVersion', { retryable: false }) } };
    }
    const negotiated = negotiateProtocol({ ...CLIENT_PEER, version: protocolVersion }, SERVER_PEER);
    if (!negotiated.compatible) {
      return {
        error: {
          status: 400,
          body: fail(ERROR_CODES.PROTOCOL_INCOMPATIBLE, negotiated.message, { retryable: false, details: { server: SERVER_PEER } }),
        },
      };
    }
    return { negotiated };
  }

  function checkSetupKey(headers, body) {
    if (setupKey === '') return null;
    const headerValue = typeof headers['x-hongguo-setup-key'] === 'string' ? headers['x-hongguo-setup-key'] : '';
    const bodyValue = isPlainObject(body) && typeof body.setupKey === 'string' ? body.setupKey : '';
    const provided = headerValue !== '' ? headerValue : bodyValue;
    if (provided === '' || !safeEqualText(setupKey, provided)) {
      return { status: 403, body: fail(ERROR_CODES.PERMISSION_DENIED, '部署设置密钥无效', { retryable: false }) };
    }
    return null;
  }

  function authenticate(headers) {
    const raw = headers.authorization || '';
    const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
    if (!match) {
      return { error: { status: 401, body: fail(ERROR_CODES.AUTH_REQUIRED, '缺少同步访问令牌', { retryable: false }) } };
    }
    const token = match[1].trim();
    if (token.length < 16 || token.length > 256) {
      return { error: { status: 401, body: fail(ERROR_CODES.AUTH_REQUIRED, '同步访问令牌无效', { retryable: false }) } };
    }
    const tokenHash = sha256Hex(token);
    let matched = null;
    for (const device of state.devices.values()) {
      if (typeof device.tokenHash === 'string' && device.tokenHash.length === tokenHash.length && safeEqualText(device.tokenHash, tokenHash)) {
        matched = device;
        break;
      }
    }
    if (!matched) {
      return { error: { status: 401, body: fail(ERROR_CODES.AUTH_REQUIRED, '同步访问令牌无效', { retryable: false }) } };
    }
    if (isRevoked(matched)) {
      return { error: { status: 403, body: fail(ERROR_CODES.PERMISSION_DENIED, '设备已被撤销，令牌已失效', { retryable: false }) } };
    }
    return { device: matched };
  }

  function rememberReceipt(opId, receipt) {
    if (typeof opId !== 'string' || opId === '') return;
    state.opReceipts.set(opId, clone(receipt));
    while (state.opReceipts.size > MAX_OP_RECEIPTS) {
      const oldest = state.opReceipts.keys().next().value;
      state.opReceipts.delete(oldest);
    }
  }

  // 墓碑回收：双条件（保留期 + 全部未撤销设备确认）。返回回收数量。
  function reclaimTombstones(now) {
    const activeDevices = [...state.devices.values()].filter((device) => !isRevoked(device));
    let reclaimed = 0;
    for (const [entityId, record] of [...state.records.entries()]) {
      if (record.tombstone !== true) continue;
      const deletedAt = Number.isFinite(record.deletedAt) ? record.deletedAt : now;
      if (now - deletedAt < retentionMs) continue;
      const allAcknowledged = activeDevices.every((device) => device.ackCursor >= record.dataVersion);
      if (!allAcknowledged) continue;
      state.records.delete(entityId);
      if (record.dataVersion + 1 > state.compactionFloor) state.compactionFloor = record.dataVersion + 1;
      reclaimed += 1;
    }
    // 压缩水位推进后保持 cursor >= compactionFloor（水位本身成为有效游标，snapshot 后可直接继续 pull）。
    if (state.compactionFloor > state.cursor) state.cursor = state.compactionFloor;
    return reclaimed;
  }

  function processOp(rawOp, now) {
    if (!isPlainObject(rawOp)) {
      return { opId: '', status: 'rejected', dataVersion: state.cursor, code: 'VALIDATION_ERROR', message: '操作必须为对象' };
    }
    const opId = typeof rawOp.opId === 'string' ? rawOp.opId : '';
    // 幂等：opId 已处理 → 返回首次回执，不改变状态。
    if (opId !== '' && state.opReceipts.has(opId)) return clone(state.opReceipts.get(opId));

    // 忽略客户端携带的 dataVersion（dataVersion 仅由服务端分配）。
    const candidate = { ...rawOp };
    delete candidate.dataVersion;

    const reject = (message) => {
      const receipt = { opId, status: 'rejected', dataVersion: state.cursor, code: 'VALIDATION_ERROR', message };
      rememberReceipt(opId, receipt);
      return clone(receipt);
    };

    const check = validateChange(candidate);
    if (!check.valid) return reject(`变更校验失败：${check.errors.join(', ')}`);

    const current = state.records.get(candidate.entityId) ?? null;
    const nextVersion = state.cursor + 1;
    const outcome = resolveChange({
      entity: candidate.entity,
      current,
      incoming: candidate,
      dataVersion: nextVersion,
      now,
    });

    let receipt;
    if (outcome.status === 'applied' && outcome.record && outcome.record.dataVersion === nextVersion) {
      state.records.set(candidate.entityId, outcome.record);
      state.cursor = nextVersion;
      receipt = { opId, status: 'applied', dataVersion: nextVersion, reason: outcome.reason };
    } else if (outcome.status === 'applied') {
      // 防御：resolver 未产出合法记录时按忽略处理，不消耗版本。
      receipt = { opId, status: 'ignored', dataVersion: current ? current.dataVersion : state.cursor, reason: 'NO_CHANGE' };
    } else {
      receipt = { opId, status: 'ignored', dataVersion: current ? current.dataVersion : state.cursor, reason: outcome.reason };
    }
    if (Array.isArray(outcome.ignoredFields) && outcome.ignoredFields.length > 0) {
      receipt.ignoredFields = outcome.ignoredFields.slice(0, 32);
    }
    rememberReceipt(opId, receipt);
    return clone(receipt);
  }

  function requireObjectBody(body) {
    if (body === undefined || body === null) return { input: {} };
    if (!isPlainObject(body)) {
      return { error: { status: 400, body: fail(ERROR_CODES.VALIDATION_ERROR, '请求体必须为 JSON 对象', { retryable: false }) } };
    }
    return { input: body };
  }

  function badRequest(message) {
    return { status: 400, body: fail(ERROR_CODES.VALIDATION_ERROR, message, { retryable: false }) };
  }

  function methodNotAllowed() {
    return { status: 405, body: fail(ERROR_CODES.VALIDATION_ERROR, '请求方法不被支持', { retryable: false }) };
  }

  function cursorExpired() {
    return {
      status: 409,
      body: fail(ERROR_CODES.CURSOR_EXPIRED, '游标已过期，需要先获取快照', {
        retryable: false,
        details: { snapshotRequired: true, cursor: state.cursor, compactionFloor: state.compactionFloor },
      }),
    };
  }

  function route(method, pathname, query, headers, body) {
    // ---------------- GET /health（免认证） ----------------
    if (pathname === '/health') {
      if (method !== 'GET') return methodNotAllowed();
      return { status: 200, body: ok({ service: 'hongguo-sync', protocolVersion: SYNC_PROTOCOL_VERSION, cursor: state.cursor }) };
    }

    // ---------------- POST /register ----------------
    if (pathname === '/register') {
      if (method !== 'POST') return methodNotAllowed();
      const parsed = requireObjectBody(body);
      if (parsed.error) return parsed.error;
      const input = parsed.input;
      const keyError = checkSetupKey(headers, input);
      if (keyError) return keyError;
      const proto = checkProtocol(input.protocolVersion);
      if (proto.error) return proto.error;
      const now = clock();
      const deviceId = randomUUID();
      const token = randomBytes(32).toString('hex');
      state.devices.set(deviceId, {
        deviceId,
        name: sanitizeLabel(input.deviceName, '未命名设备', MAX_BODY_LABEL),
        platform: sanitizeLabel(input.platform, 'unknown', 32),
        appVersion: sanitizeLabel(input.appVersion, '0.0.0', 64),
        createdAt: now,
        lastSeenAt: now,
        ackCursor: 0,
        revokedAt: null,
        tokenHash: sha256Hex(token),
      });
      persist();
      return {
        status: 201,
        body: ok({ deviceId, token, protocol: { ...SERVER_PEER }, cursor: state.cursor }),
      };
    }

    // ---------------- POST /push ----------------
    if (pathname === '/push') {
      if (method !== 'POST') return methodNotAllowed();
      const auth = authenticate(headers);
      if (auth.error) return auth.error;
      const device = auth.device;
      const parsed = requireObjectBody(body);
      if (parsed.error) return parsed.error;
      const input = parsed.input;
      const proto = checkProtocol(input.protocolVersion);
      if (proto.error) return proto.error;
      if (typeof input.deviceId !== 'string' || input.deviceId === '') return badRequest('缺少 deviceId');
      if (input.deviceId !== device.deviceId) {
        return { status: 403, body: fail(ERROR_CODES.PERMISSION_DENIED, 'deviceId 与令牌所属设备不一致', { retryable: false }) };
      }
      if (!Array.isArray(input.ops)) return badRequest('ops 必须为数组');
      if (input.ops.length > MAX_OPS_PER_PUSH) return badRequest(`单次推送最多 ${MAX_OPS_PER_PUSH} 个操作`);
      const bodyCursor = Number.isInteger(input.cursor) && input.cursor >= 0 ? Math.min(input.cursor, state.cursor) : null;
      const clientCursor = bodyCursor === null ? device.ackCursor : bodyCursor;
      if (clientCursor < state.compactionFloor) return cursorExpired();
      const now = clock();
      const results = [];
      for (const rawOp of input.ops) results.push(processOp(rawOp, now));
      device.lastSeenAt = now;
      device.ackCursor = Math.max(device.ackCursor, clientCursor);
      // 写后尝试回收墓碑（仍受双条件约束，不会提前回收）。
      reclaimTombstones(now);
      persist();
      return { status: 200, body: ok({ results, cursor: state.cursor }) };
    }

    // ---------------- GET /pull ----------------
    if (pathname === '/pull') {
      if (method !== 'GET') return methodNotAllowed();
      const auth = authenticate(headers);
      if (auth.error) return auth.error;
      const device = auth.device;
      const since = parseNonNegInt(query.since);
      if (since === null) return badRequest('since 必须是非负整数');
      let limit = parseNonNegInt(query.limit);
      if (limit === null || limit <= 0) limit = DEFAULT_PULL_LIMIT;
      limit = Math.min(limit, pullLimitCap);
      if (since > state.cursor) return badRequest('since 超过服务端最新游标');
      if (since < state.compactionFloor) return cursorExpired();
      const matching = [];
      for (const record of state.records.values()) {
        if (record.dataVersion > since) matching.push(record);
      }
      matching.sort((a, b) => a.dataVersion - b.dataVersion);
      const page = matching.slice(0, limit);
      const hasMore = matching.length > page.length;
      const changes = page.map(toPublicRecord);
      const cursor = changes.length > 0 ? changes[changes.length - 1].dataVersion : state.cursor;
      device.lastSeenAt = clock();
      persist();
      return { status: 200, body: ok({ changes, cursor, hasMore }) };
    }

    // ---------------- GET /snapshot ----------------
    if (pathname === '/snapshot') {
      if (method !== 'GET') return methodNotAllowed();
      const auth = authenticate(headers);
      if (auth.error) return auth.error;
      const device = auth.device;
      const records = [...state.records.values()]
        .sort((a, b) => a.dataVersion - b.dataVersion)
        .map(toPublicRecord);
      device.lastSeenAt = clock();
      persist();
      return { status: 200, body: ok({ cursor: state.cursor, protocol: { ...SERVER_PEER }, records }) };
    }

    // ---------------- POST /heartbeat ----------------
    if (pathname === '/heartbeat') {
      if (method !== 'POST') return methodNotAllowed();
      const auth = authenticate(headers);
      if (auth.error) return auth.error;
      const device = auth.device;
      const parsed = requireObjectBody(body);
      if (parsed.error) return parsed.error;
      const input = parsed.input;
      const proto = checkProtocol(input.protocolVersion);
      if (proto.error) return proto.error;
      if (typeof input.deviceId !== 'string' || input.deviceId === '') return badRequest('缺少 deviceId');
      if (input.deviceId !== device.deviceId) {
        return { status: 403, body: fail(ERROR_CODES.PERMISSION_DENIED, 'deviceId 与令牌所属设备不一致', { retryable: false }) };
      }
      const cursor = parseNonNegInt(input.cursor);
      if (cursor === null) return badRequest('cursor 必须是非负整数');
      const now = clock();
      device.lastSeenAt = now;
      device.ackCursor = Math.max(device.ackCursor, Math.min(cursor, state.cursor));
      if (typeof input.appVersion === 'string' && input.appVersion.trim() !== '') {
        device.appVersion = sanitizeLabel(input.appVersion, device.appVersion, 64);
      }
      const reclaimed = reclaimTombstones(now);
      persist();
      return {
        status: 200,
        body: ok({ cursor: state.cursor, tombstonesReclaimed: reclaimed, compactionFloor: state.compactionFloor }),
      };
    }

    // ---------------- GET /devices ----------------
    if (pathname === '/devices') {
      if (method !== 'GET') return methodNotAllowed();
      const auth = authenticate(headers);
      if (auth.error) return auth.error;
      const devices = [...state.devices.values()]
        .sort((a, b) => (a.createdAt - b.createdAt) || (a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0))
        .map(publicDevice);
      return { status: 200, body: ok({ devices }) };
    }

    // ---------------- POST /devices/revoke ----------------
    if (pathname === '/devices/revoke') {
      if (method !== 'POST') return methodNotAllowed();
      const parsed = requireObjectBody(body);
      if (parsed.error) return parsed.error;
      const input = parsed.input;
      if (setupKey !== '') {
        // 配置了部署设置密钥时：撤销必须校验 setupKey（头 x-hongguo-setup-key 或 body.setupKey）。
        const keyError = checkSetupKey(headers, input);
        if (keyError) return keyError;
      } else {
        // 未配置 setupKey 时：需要任一有效（未撤销）设备令牌。
        const auth = authenticate(headers);
        if (auth.error) return auth.error;
      }
      if (typeof input.deviceId !== 'string' || input.deviceId === '') return badRequest('缺少 deviceId');
      const target = state.devices.get(input.deviceId);
      if (!target) return { status: 404, body: fail(ERROR_CODES.NOT_FOUND, '设备不存在', { retryable: false }) };
      if (!isRevoked(target)) target.revokedAt = clock();
      persist();
      return { status: 200, body: ok({ device: publicDevice(target), revoked: true, cursor: state.cursor }) };
    }

    return { status: 404, body: fail(ERROR_CODES.NOT_FOUND, '同步接口不存在', { retryable: false }) };
  }

  async function dispatch(request) {
    try {
      if (closed) return { status: 503, body: fail(ERROR_CODES.INTERNAL, '同步服务已关闭', { retryable: true }) };
      const method = String(request?.method || 'GET').toUpperCase();
      const rawPath = typeof request?.path === 'string' && request.path !== '' ? request.path : '/';
      const queryIndex = rawPath.indexOf('?');
      let pathname = queryIndex >= 0 ? rawPath.slice(0, queryIndex) : rawPath;
      if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1);
      const query = {
        ...parseQueryString(queryIndex >= 0 ? rawPath.slice(queryIndex + 1) : ''),
        ...normalizeQuery(request?.query),
      };
      const headers = normalizeHeaders(request?.headers);
      return route(method, pathname, query, headers, request?.body);
    } catch {
      return { status: 500, body: fail(ERROR_CODES.INTERNAL, '同步服务内部错误', { retryable: true }) };
    }
  }

  // 进程内串行：所有请求按到达顺序排队执行，持久化写入在队列内同步完成（临时文件 + rename）。
  function handle(request) {
    const run = queue.then(() => dispatch(request), () => dispatch(request));
    queue = run.then(() => {}, () => {});
    return run;
  }

  async function close() {
    closed = true;
    await queue;
  }

  return { handle, close };
}
