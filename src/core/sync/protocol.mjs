// HongGuo Sync 协议基础（纯 ESM；不依赖 Node/浏览器全局或内置模块）。
// 规范来源：docs/cross-platform-architecture.md §4 与 .local/analysis/wave1/CONTRACTS.md §3/§4。
// 本文件固化的版本化规则（SYNC_PROTOCOL_RULES_VERSION = '1.0'）：
//   R1 兼容性只看主版本区间交集（N/N-1）；交集为空 → PROTOCOL_INCOMPATIBLE。
//   R2 协商主版本 = 交集内的最高主版本。
//   R3 同主版本次版本只做可忽略的加法：当选定主版本等于双方 version 的主版本时，
//      协商次版本 = min(客户端次版本, 服务端次版本)；客户端次版本更高时 downgraded=true，
//      服务端次版本更高时由客户端按可忽略新增字段处理；否则（回退到旧主版本）次版本为 0。
//   R4 时间规范化：非有限数/负数 → 0；大于 now + maxFutureSkewMs （默认 5 分钟）→ now；否则原值。
//   R5 总排序：(normalizedUpdatedAt, deviceId, opId) 按 UTF-16 码元字典序升序，较大者胜；
//      不使用 localeCompare，保证跨语言实现一致。
//   R6 未知实体/未知字段：校验阶段拒绝未知实体；实体内部未知字段按“可忽略的加法”容忍并忽略（不报错）。
import { SYNC_PROTOCOL_VERSION } from '../version.mjs';

export { SYNC_PROTOCOL_VERSION };
export const SYNC_PROTOCOL_RULES_VERSION = '1.0';

// 服务端默认握手能力：只支持主版本 1（N-1 = 0 不在支持范围）。
export const DEFAULT_SERVER_PROTOCOL = Object.freeze({ minMajor: 1, maxMajor: 1, version: SYNC_PROTOCOL_VERSION });

export const SYNC_ENTITIES = Object.freeze([
  'library',
  'playbackProgress',
  'resumePointer',
  'watch',
  'settings',
  'device',
  'download',
]);

export const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
export const ENTITY_ID_MAX_LENGTH = 200;
export const OP_ID_MAX_LENGTH = 200;

const ID_TOKEN_PATTERN = /^[^\s:]{1,160}$/;
const PROTOCOL_VERSION_PATTERN = /^(\d{1,6})\.(\d{1,6})$/;

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isIdToken(value) {
  return typeof value === 'string' && ID_TOKEN_PATTERN.test(value);
}

function assertIdToken(value, name) {
  if (!isIdToken(value)) throw new TypeError(`${name} 必须是 1-160 个字符且不含空白或冒号的字符串`);
  return value;
}

// ---------------------------------------------------------------------------
// 协议版本解析与协商
// ---------------------------------------------------------------------------

export function parseProtocolVersion(version) {
  if (typeof version !== 'string') return null;
  const match = PROTOCOL_VERSION_PATTERN.exec(version.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor)) return null;
  return { major, minor };
}

function readPeer(peer) {
  if (!isPlainObject(peer)) return null;
  const { minMajor, maxMajor, version } = peer;
  if (!Number.isInteger(minMajor) || !Number.isInteger(maxMajor)) return null;
  if (minMajor < 0 || maxMajor < 0 || minMajor > maxMajor) return null;
  const parsed = parseProtocolVersion(version);
  if (!parsed) return null;
  // version 的主版本必须落在声明的区间内，否则描述自相矛盾。
  if (parsed.major < minMajor || parsed.major > maxMajor) return null;
  return { minMajor, maxMajor, major: parsed.major, minor: parsed.minor };
}

function incompatible(message) {
  return { compatible: false, code: 'PROTOCOL_INCOMPATIBLE', message };
}

// negotiateProtocol({ client:{minMajor,maxMajor,version}, server:{minMajor,maxMajor,version} })
// → { compatible:true, major, version, minor, downgraded } 或 { compatible:false, code, message }
export function negotiateProtocol(client, server) {
  const c = readPeer(client);
  const s = readPeer(server);
  if (!c || !s) {
    return incompatible('协议版本描述无效：需要 { minMajor, maxMajor, version: "<major>.<minor>" }，且 version 主版本位于区间内');
  }
  const low = Math.max(c.minMajor, s.minMajor);
  const high = Math.min(c.maxMajor, s.maxMajor);
  if (low > high) {
    return incompatible(`同步协议主版本不兼容：客户端支持 ${c.minMajor}-${c.maxMajor}，服务端支持 ${s.minMajor}-${s.maxMajor}`);
  }
  // 规则 R2：取交集最高主版本（N 优先于 N-1）。
  const major = high;
  let minor = 0;
  let downgraded = false;
  // 规则 R3：仅当双方声明 version 的主版本就是选定主版本时，取次版本较小值。
  if (major === c.major && major === s.major) {
    minor = Math.min(c.minor, s.minor);
    downgraded = c.minor > s.minor;
  }
  return { compatible: true, major, version: `${major}.${minor}`, minor, downgraded };
}

// ---------------------------------------------------------------------------
// 变更信封校验（CONTRACTS §4）
// ---------------------------------------------------------------------------

// validateChange(change, { allowDataVersion = false })
// → { valid, errors: string[] }
// dataVersion 由服务端分配；客户端载荷（及默认校验）携带 dataVersion 一律拒绝。
// 服务端在忽略/剥离客户端 dataVersion 后可用 allowDataVersion:true（或先删除该键）再校验。
export function validateChange(change, options = {}) {
  const allowDataVersion = options.allowDataVersion === true;
  const errors = [];
  if (!isPlainObject(change)) return { valid: false, errors: ['CHANGE_NOT_OBJECT'] };

  if (typeof change.protocolVersion !== 'string' || change.protocolVersion.trim() === '') {
    errors.push('PROTOCOL_VERSION_INVALID');
  } else if (change.protocolVersion.length > 32) {
    errors.push('PROTOCOL_VERSION_INVALID');
  }

  if (typeof change.opId !== 'string' || change.opId.trim() === '' || change.opId.length > OP_ID_MAX_LENGTH) {
    errors.push('OP_ID_INVALID');
  }

  const entityOk = typeof change.entity === 'string' && SYNC_ENTITIES.includes(change.entity);
  if (!entityOk) errors.push('ENTITY_INVALID');

  const parsed = parseEntityId(change.entityId);
  if (!parsed) errors.push('ENTITY_ID_INVALID');
  else if (entityOk && parsed.entity !== change.entity) errors.push('ENTITY_ID_MISMATCH');

  if (!isPlainObject(change.fields)) errors.push('FIELDS_INVALID');

  if (!Number.isInteger(change.baseVersion) || change.baseVersion < 0) errors.push('BASE_VERSION_INVALID');

  if (typeof change.updatedAt !== 'number' || !Number.isFinite(change.updatedAt)) errors.push('UPDATED_AT_INVALID');

  if (typeof change.deviceId !== 'string' || change.deviceId.trim() === '') errors.push('DEVICE_ID_INVALID');

  if (typeof change.tombstone !== 'boolean') errors.push('TOMBSTONE_INVALID');

  if (!allowDataVersion) {
    const hasDataVersion = Object.prototype.hasOwnProperty.call(change, 'dataVersion') && change.dataVersion !== undefined;
    if (hasDataVersion) errors.push('DATA_VERSION_NOT_ALLOWED');
  }

  return { valid: errors.length === 0, errors };
}

// ---------------------------------------------------------------------------
// 规范化时间与总排序
// ---------------------------------------------------------------------------

// R4：非数字/非有限数 → 0；<= 0 → 0；大于 now + skew → now；否则原值。
// now 非有限数时按 0 处理（因此任何正时间都会被视为未来而被钳制到 0，调用方必须传入可信 now）。
export function normalizeUpdatedAt(updatedAt, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : 0;
  const skew = Number.isFinite(options.maxFutureSkewMs) && options.maxFutureSkewMs >= 0
    ? options.maxFutureSkewMs
    : MAX_FUTURE_SKEW_MS;
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return 0;
  if (updatedAt <= 0) return 0;
  if (updatedAt > now + skew) return now;
  return updatedAt;
}

function opTime(op) {
  if (op && typeof op === 'object') {
    if (typeof op.normalizedUpdatedAt === 'number' && Number.isFinite(op.normalizedUpdatedAt)) return op.normalizedUpdatedAt;
    if (typeof op.updatedAt === 'number' && Number.isFinite(op.updatedAt)) return op.updatedAt;
  }
  return 0;
}

// compareOps(a, b)：按 (时间, deviceId, opId) 升序比较；返回 -1 / 0 / 1，较大者胜。
// 传入的 a/b 应已规范化（优先读 normalizedUpdatedAt，否则读 updatedAt）；本函数不重新取 now。
export function compareOps(a, b) {
  const ta = opTime(a);
  const tb = opTime(b);
  if (ta !== tb) return ta < tb ? -1 : 1;
  const da = typeof a?.deviceId === 'string' ? a.deviceId : '';
  const db = typeof b?.deviceId === 'string' ? b.deviceId : '';
  if (da !== db) return da < db ? -1 : 1;
  const oa = typeof a?.opId === 'string' ? a.opId : '';
  const ob = typeof b?.opId === 'string' ? b.opId : '';
  if (oa !== ob) return oa < ob ? -1 : 1;
  return 0;
}

// ---------------------------------------------------------------------------
// 实体 ID 构造与解析
// 规则：entityId 由 ':' 分隔；任何片段非空、不含空白与冒号，长度 1-160；总长度 <= 200。
//   library          → library:<seriesId>
//   playbackProgress → series:<seriesId>:episode:<vid>
//   resumePointer    → series:<seriesId>:resume
//   watch            → watch:<seriesId>:<vid>
//   settings         → settings:user
//   device           → device:<deviceId>
//   download         → download:<ownerDeviceId>:<taskId>
// 构造器对非法输入抛 TypeError；解析器对非法输入返回 null（不抛错）。
// ---------------------------------------------------------------------------

export function libraryEntityId(seriesId) {
  return `library:${assertIdToken(seriesId, 'seriesId')}`;
}

export function progressEntityId(seriesId, vid) {
  return `series:${assertIdToken(seriesId, 'seriesId')}:episode:${assertIdToken(vid, 'vid')}`;
}

export function resumePointerEntityId(seriesId) {
  return `series:${assertIdToken(seriesId, 'seriesId')}:resume`;
}

export function watchEntityId(seriesId, vid) {
  return `watch:${assertIdToken(seriesId, 'seriesId')}:${assertIdToken(vid, 'vid')}`;
}

export function settingsEntityId() {
  return 'settings:user';
}

export function deviceEntityId(deviceId) {
  return `device:${assertIdToken(deviceId, 'deviceId')}`;
}

export function downloadEntityId(ownerDeviceId, taskId) {
  return `download:${assertIdToken(ownerDeviceId, 'ownerDeviceId')}:${assertIdToken(taskId, 'taskId')}`;
}

export function parseEntityId(entityId) {
  if (typeof entityId !== 'string' || entityId.length === 0 || entityId.length > ENTITY_ID_MAX_LENGTH) return null;
  const parts = entityId.split(':');
  if (parts[0] === 'library' && parts.length === 2 && isIdToken(parts[1])) {
    return { entity: 'library', seriesId: parts[1] };
  }
  if (parts[0] === 'series' && parts.length === 4 && parts[2] === 'episode' && isIdToken(parts[1]) && isIdToken(parts[3])) {
    return { entity: 'playbackProgress', seriesId: parts[1], vid: parts[3] };
  }
  if (parts[0] === 'series' && parts.length === 3 && parts[2] === 'resume' && isIdToken(parts[1])) {
    return { entity: 'resumePointer', seriesId: parts[1] };
  }
  if (parts[0] === 'watch' && parts.length === 3 && isIdToken(parts[1]) && isIdToken(parts[2])) {
    return { entity: 'watch', seriesId: parts[1], vid: parts[2] };
  }
  if (parts[0] === 'settings' && parts.length === 2 && parts[1] === 'user') {
    return { entity: 'settings' };
  }
  if (parts[0] === 'device' && parts.length === 2 && isIdToken(parts[1])) {
    return { entity: 'device', deviceId: parts[1] };
  }
  if (parts[0] === 'download' && parts.length === 3 && isIdToken(parts[1]) && isIdToken(parts[2])) {
    return { entity: 'download', ownerDeviceId: parts[1], taskId: parts[2] };
  }
  return null;
}

// 便捷函数：实体与其 entityId 是否一致。
export function entityIdMatchesEntity(entity, entityId) {
  const parsed = parseEntityId(entityId);
  return Boolean(parsed && parsed.entity === entity);
}
