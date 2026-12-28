// HongGuo Sync 冲突合并引擎（纯 ESM；确定性、无静默丢数据）。
// 规范来源：docs/cross-platform-architecture.md §4.3 与 .local/analysis/wave1/CONTRACTS.md §4。
// 规则版本：SYNC_PROTOCOL_RULES_VERSION（见 protocol.mjs）。
//
// 记录（record）是服务端内部状态，也是客户端 pull/snapshot 载荷的来源：
//   { entity, entityId, fields, dataVersion, updatedAt, deviceId, lastOpId, tombstone,
//     deletedAt?, fieldMeta? }
// - updatedAt 为规范化时间；deviceId/lastOpId 为最近一次被接受操作的操作键。
// - deletedAt 仅在 tombstone=true 时存在，等于服务端确认删除时的 now（墓碑保留期起点）。
// - fieldMeta 仅 library/settings/device/download 使用，记录每个字段最后胜出操作的
//   (normalizedUpdatedAt, deviceId, opId)；它是服务端内部字段，不进入 pull/snapshot 载荷。
// - 所有实体状态都在 fields 中（watch 的 generation、playbackProgress 的 resetGeneration 亦然）。
//
// 理由（reason）字符串是稳定契约，写入 conformance/sync/*.json 夹具；修改含义必须升版本。
//
// 输入不可变：本模块不修改 current / incoming 及其嵌套对象；返回值总是新对象（ignored 时返回 current 原引用）。
import {
  compareOps,
  normalizeUpdatedAt,
  parseEntityId,
  isPlainObject,
} from './protocol.mjs';

export const SYNC_PROTOCOL_RULES_VERSION = '1.0';

// 与 CONTRACTS §1 settings.mjs 定义保持一致（此处重复声明以避免与并行工作耦合）。
export const SYNCABLE_SETTING_KEYS = Object.freeze([
  'locale',
  'theme',
  'playback.autoNext',
  'playback.defaultQuality',
  'playback.volume',
  'downloads.quality',
  'notifications.enabled',
]);
export const DEVICE_LOCAL_SETTING_KEYS = Object.freeze([
  'proxy',
  'downloadDirectory',
  'windowBounds',
  'closeToTray',
  'gpuSafeMode',
  'zoomFactor',
  'trayEnabled',
  'deviceLocal',
]);

export const LIBRARY_FIELDS = Object.freeze(['favorite', 'followed', 'managed', 'title', 'coverUrl']);
export const RESUMEPOINTER_FIELDS = Object.freeze(['vid', 'vidIndex', 'positionSec']);
export const DEVICE_FIELDS = Object.freeze(['name', 'platform', 'osVersion', 'appVersion', 'buildNumber']);
export const PROGRESS_INTENTS = Object.freeze(['sample', 'seek', 'reset', 'explicit']);
export const DOWNLOAD_ALLOWED_FIELDS = Object.freeze([
  'seriesId',
  'episodeVid',
  'vidIndex',
  'title',
  'quality',
  'status',
  'progress',
  'errorCode',
  'completedByDeviceId',
  'createdAt',
]);
// 本机/敏感字段：即使出现在同步载荷中也一律剥离，绝不进入记录或 pull 载荷。
export const DOWNLOAD_FORBIDDEN_FIELDS = Object.freeze([
  'destination',
  'path',
  'url',
  'headers',
  'bytesLocal',
  'localPath',
  'filePath',
  'savePath',
  'directory',
  'uri',
  'signedUrl',
  'sourceUrl',
  'playlistUrl',
  'segmentUrls',
  'cookie',
  'token',
  'authorization',
  'bytes',
]);

const PROGRESS_FIELDS = ['vid', 'vidIndex', 'positionSec', 'durationSec', 'completed', 'intent', 'resetGeneration'];
const INTENT_TIER = Object.freeze({ reset: 3, seek: 2, explicit: 2, sample: 1 });
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function safeSet(target, key, value) {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

function isNonNegInt(value) {
  return Number.isInteger(value) && value >= 0;
}

function finiteNonNeg(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function stringField(value, maxLength) {
  return typeof value === 'string' ? value.slice(0, maxLength) : undefined;
}

// 深拷贝 JSON 值（限制深度/数组长度；危险键与不可序列化值被丢弃）。
export function cloneValue(value, depth = 0) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (depth > 6) return null;
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => cloneValue(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      if (DANGEROUS_KEYS.has(key)) continue;
      safeSet(out, key, cloneValue(value[key], depth + 1));
    }
    return out;
  }
  return null;
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  if (typeof a === 'object') {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every((key) => Object.prototype.hasOwnProperty.call(b, key) && deepEqual(a[key], b[key]));
  }
  return false;
}

function result(status, reason, record, extra) {
  return extra ? { status, reason, record, ...extra } : { status, reason, record };
}

// 把 incoming 变更规范化为操作键；updatedAt 一律由 now 重新规范化（不信任客户端预置值）。
function makeOp(incoming, now, maxFutureSkewMs) {
  const normalizedUpdatedAt = normalizeUpdatedAt(incoming.updatedAt, { now, maxFutureSkewMs });
  return {
    normalizedUpdatedAt,
    updatedAt: normalizedUpdatedAt,
    deviceId: typeof incoming.deviceId === 'string' ? incoming.deviceId : '',
    opId: typeof incoming.opId === 'string' ? incoming.opId : '',
    baseVersion: isNonNegInt(incoming.baseVersion) ? incoming.baseVersion : 0,
    tombstone: incoming.tombstone === true,
    fields: isPlainObject(incoming.fields) ? incoming.fields : {},
  };
}

function opKey(op) {
  return { normalizedUpdatedAt: op.normalizedUpdatedAt, deviceId: op.deviceId, opId: op.opId };
}

function recordOp(record) {
  return { normalizedUpdatedAt: record.updatedAt, deviceId: record.deviceId, opId: record.lastOpId };
}

function makeRecord({ entity, entityId, fields, dataVersion, updatedAt, deviceId, opId, tombstone, deletedAt, fieldMeta }) {
  const record = {
    entity,
    entityId,
    fields,
    dataVersion,
    updatedAt,
    deviceId,
    lastOpId: opId,
    tombstone: tombstone === true,
  };
  if (record.tombstone) record.deletedAt = Number.isFinite(deletedAt) ? deletedAt : 0;
  if (fieldMeta) record.fieldMeta = fieldMeta;
  return record;
}

function cloneMeta(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const time = Number.isFinite(meta.normalizedUpdatedAt) ? meta.normalizedUpdatedAt : finiteNonNeg(meta.updatedAt);
  return {
    normalizedUpdatedAt: time,
    deviceId: typeof meta.deviceId === 'string' ? meta.deviceId : '',
    opId: typeof meta.opId === 'string' ? meta.opId : '',
  };
}

// 为 current 的所有既有字段补齐 fieldMeta（缺失时回退到记录级最近操作，保证后续更新语义稳定）。
function materializeFieldMeta(current) {
  const next = {};
  if (current.fieldMeta && typeof current.fieldMeta === 'object') {
    for (const key of Object.keys(current.fieldMeta)) {
      if (DANGEROUS_KEYS.has(key)) continue;
      const meta = cloneMeta(current.fieldMeta[key]);
      if (meta) safeSet(next, key, meta);
    }
  }
  const fallback = recordOp(current);
  if (isPlainObject(current.fields)) {
    for (const key of Object.keys(current.fields)) {
      if (DANGEROUS_KEYS.has(key)) continue;
      if (!Object.prototype.hasOwnProperty.call(next, key)) safeSet(next, key, fallback);
    }
  }
  return next;
}

// 字段已有元数据 → 使用该字段最后胜出操作键；记录里有该字段但缺元数据 → 回退到记录级最近操作；
// 记录里从未出现该字段（全新字段）→ 返回 null 表示没有既有写入者，incoming 直接胜出。
function metaFor(current, field) {
  if (current.fieldMeta && typeof current.fieldMeta === 'object' && Object.prototype.hasOwnProperty.call(current.fieldMeta, field)) {
    const meta = cloneMeta(current.fieldMeta[field]);
    if (meta) return meta;
  }
  const exists = isPlainObject(current.fields) && Object.prototype.hasOwnProperty.call(current.fields, field);
  return exists ? recordOp(current) : null;
}

function fieldMetaFromOp(op, fields) {
  const meta = {};
  for (const key of Object.keys(fields)) safeSet(meta, key, opKey(op));
  return meta;
}

// 逐字段合并（library/settings/device/download 共用）：
// 因果后继（baseVersion === current.dataVersion）所有字段直接胜出；否则逐字段比较
// fieldMeta（缺失回退记录级最近操作），仅 (updatedAt, deviceId, opId) 严格更大者胜出。
function mergeFieldsByMeta(current, op, inFields) {
  const causal = op.baseVersion === current.dataVersion;
  const nextFields = cloneValue(current.fields);
  const nextMeta = materializeFieldMeta(current);
  const staleFields = [];
  const changedFields = [];
  for (const key of Object.keys(inFields)) {
    const meta = metaFor(current, key);
    if (!causal && meta !== null && compareOps(op, meta) <= 0) {
      staleFields.push(key);
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(nextFields, key) && deepEqual(nextFields[key], inFields[key])) {
      // 胜出但值相同：不算实际变化，也不改写 fieldMeta。
      continue;
    }
    safeSet(nextFields, key, cloneValue(inFields[key]));
    safeSet(nextMeta, key, opKey(op));
    changedFields.push(key);
  }
  return { causal, nextFields, nextMeta, staleFields, changedFields };
}

function mergedOutcome({ entity, entityId, current, op, dataVersion, merged, ignoredFields, inCount }) {
  const extraIgnored = ignoredFields.concat(merged.staleFields);
  const extra = extraIgnored.length ? { ignoredFields: extraIgnored } : {};
  if (merged.changedFields.length === 0) {
    const allStale = inCount > 0 && merged.staleFields.length === inCount;
    return result('ignored', allStale ? 'STALE_FIELDS' : 'NO_CHANGE', current, extra);
  }
  const record = makeRecord({
    entity,
    entityId,
    fields: merged.nextFields,
    dataVersion,
    updatedAt: op.updatedAt,
    deviceId: op.deviceId,
    opId: op.opId,
    tombstone: false,
    fieldMeta: merged.nextMeta,
  });
  return result('applied', 'MERGED', record, { ...extra, changedFields: merged.changedFields });
}

// ===========================================================================
// library：逐字段并发合并 + 墓碑/再添加观察删除版本
// ===========================================================================

function sanitizeLibraryFields(fields) {
  const out = {};
  const ignored = [];
  for (const key of Object.keys(fields)) {
    const value = fields[key];
    if (key === 'favorite' || key === 'followed' || key === 'managed') {
      if (typeof value === 'boolean') safeSet(out, key, value);
      else ignored.push(key);
    } else if (key === 'title' || key === 'coverUrl') {
      if (typeof value === 'string') safeSet(out, key, value.slice(0, key === 'coverUrl' ? 2048 : 512));
      else ignored.push(key);
    } else {
      ignored.push(key); // 未知字段：可忽略的加法 → 忽略不报错
    }
  }
  return { fields: out, ignoredFields: ignored };
}

export function resolveLibraryChange({ current, incoming, dataVersion, now, maxFutureSkewMs }) {
  const op = makeOp(incoming, now, maxFutureSkewMs);
  const entity = 'library';
  const entityId = incoming.entityId;
  const { fields: inFields, ignoredFields } = sanitizeLibraryFields(op.fields);
  const extra = ignoredFields.length ? { ignoredFields } : {};

  if (!current) {
    const record = makeRecord({
      entity,
      entityId,
      fields: inFields,
      dataVersion,
      updatedAt: op.updatedAt,
      deviceId: op.deviceId,
      opId: op.opId,
      tombstone: op.tombstone,
      deletedAt: now,
      fieldMeta: fieldMetaFromOp(op, inFields),
    });
    return result('applied', op.tombstone ? 'TOMBSTONED' : 'CREATED', record, extra);
  }

  const currentOp = recordOp(current);

  if (current.tombstone) {
    // 墓碑记录：删除前的离线更新（未观察删除）不得复活；只有已观察删除的显式再添加可恢复。
    if (op.tombstone) return result('ignored', 'ALREADY_TOMBSTONED', current, extra);
    if (op.baseVersion >= current.dataVersion) {
      const record = makeRecord({
        entity,
        entityId,
        fields: inFields,
        dataVersion,
        updatedAt: op.updatedAt,
        deviceId: op.deviceId,
        opId: op.opId,
        tombstone: false,
        fieldMeta: fieldMetaFromOp(op, inFields),
      });
      return result('applied', 'RESTORED', record, extra);
    }
    return result('ignored', 'TOMBSTONED', current, extra);
  }

  if (op.tombstone) {
    // 删除：需因果后继或总排序胜过当前活跃记录。
    const causal = op.baseVersion === current.dataVersion;
    if (!causal && compareOps(op, currentOp) <= 0) return result('ignored', 'DELETE_STALE', current, extra);
    const record = makeRecord({
      entity,
      entityId,
      fields: cloneValue(current.fields),
      dataVersion,
      updatedAt: op.updatedAt,
      deviceId: op.deviceId,
      opId: op.opId,
      tombstone: true,
      deletedAt: now,
      fieldMeta: materializeFieldMeta(current),
    });
    return result('applied', 'TOMBSTONED', record, extra);
  }

  const merged = mergeFieldsByMeta(current, op, inFields);
  return mergedOutcome({ entity, entityId, current, op, dataVersion, merged, ignoredFields, inCount: Object.keys(inFields).length });
}

// ===========================================================================
// watch：代际并集/清除墓碑/重新观看
//   fields = { watched: boolean, generation: 非负整数 }
//   - 同代际 watched 取并集（已看保持已看，不重复计版本）。
//   - 清除/标记未看：op.tombstone === true 或 fields.watched === false。同代际清除会写入新代际
//     （current.generation + 1）；也可直接声明更高代际。
//   - 旧代际（g < 当前代际）任何操作一律忽略，不得复活。
//   - 已清除（墓碑）后重新观看必须声明更高代际（通常 generation = current.generation + 1）。
// ===========================================================================

export function resolveWatchChange({ current, incoming, dataVersion, now, maxFutureSkewMs }) {
  const op = makeOp(incoming, now, maxFutureSkewMs);
  const entity = 'watch';
  const entityId = incoming.entityId;
  const rawGen = op.fields.generation;
  const g = isNonNegInt(rawGen) ? rawGen : 0;
  const clearIntent = op.tombstone === true || op.fields.watched === false;
  const curGen = current && isNonNegInt(current.fields?.generation) ? current.fields.generation : 0;
  const ignoredFields = [];
  for (const key of Object.keys(op.fields)) {
    if (key !== 'watched' && key !== 'generation') ignoredFields.push(key);
  }
  const extra = ignoredFields.length ? { ignoredFields } : {};

  const watchedRecord = (generation) => makeRecord({
    entity,
    entityId,
    fields: { watched: true, generation },
    dataVersion,
    updatedAt: op.updatedAt,
    deviceId: op.deviceId,
    opId: op.opId,
    tombstone: false,
  });
  const clearedRecord = (generation) => makeRecord({
    entity,
    entityId,
    fields: { watched: false, generation },
    dataVersion,
    updatedAt: op.updatedAt,
    deviceId: op.deviceId,
    opId: op.opId,
    tombstone: true,
    deletedAt: now,
  });

  if (!current) {
    if (clearIntent) {
      // 显式清除写新代际：从未知代际 0 起算为 1，或采用客户端声明的更高代际。
      return result('applied', 'CLEARED', clearedRecord(g === 0 ? 1 : g), extra);
    }
    return result('applied', 'WATCHED', watchedRecord(g), extra);
  }

  if (g < curGen) return result('ignored', 'STALE_GENERATION', current, extra);

  if (clearIntent) {
    if (current.tombstone) {
      if (g > curGen) return result('applied', 'CLEARED', clearedRecord(g), extra);
      return result('ignored', 'NO_CHANGE', current, extra);
    }
    return result('applied', 'CLEARED', clearedRecord(g === curGen ? curGen + 1 : g), extra);
  }

  // 观看意图（tombstone=false 且 watched !== false）
  if (current.tombstone) {
    if (g > curGen) return result('applied', 'REWATCHED', watchedRecord(g), extra);
    return result('ignored', 'CLEARED_IN_GENERATION', current, extra);
  }
  if (g === curGen) return result('ignored', 'NO_CHANGE', current, extra);
  return result('applied', 'WATCHED', watchedRecord(g), extra);
}

// ===========================================================================
// playbackProgress：代际 / reset 覆盖 / 意图优先级 / completed 优先 / 总排序 / 整记录覆盖
//   fields = { vid, vidIndex, positionSec, durationSec, completed, intent, resetGeneration }
//   - intent === 'reset' 且 resetGeneration > current.resetGeneration：新代际覆盖全部旧进度
//     （positionSec 归 0、completed 强制 false）。
//   - resetGeneration < current.resetGeneration：忽略。
//   - resetGeneration > current.resetGeneration 但 intent !== 'reset'：非 reset 不可提高代际 → 忽略。
//   - 同代际：因果后继（baseVersion === current.dataVersion）接受；
//     并发按意图优先级 reset(3) > seek/explicit(2) > sample(1)；
//     同为 sample 时 completed:true 优先，再总排序；同为其他意图总排序。
//   - 胜者整条记录覆盖（不做逐字段合并）。
// ===========================================================================

export function resolveProgressChange({ current, incoming, dataVersion, now, maxFutureSkewMs }) {
  const op = makeOp(incoming, now, maxFutureSkewMs);
  const entity = 'playbackProgress';
  const entityId = incoming.entityId;
  if (op.tombstone) return result('ignored', 'TOMBSTONE_NOT_SUPPORTED', current ?? null);

  const parsed = parseEntityId(entityId);
  const vid = parsed && parsed.entity === 'playbackProgress' && parsed.vid
    ? parsed.vid
    : (typeof op.fields.vid === 'string' ? op.fields.vid : '');
  const intent = PROGRESS_INTENTS.includes(op.fields.intent) ? op.fields.intent : 'sample';
  const resetGeneration = isNonNegInt(op.fields.resetGeneration) ? op.fields.resetGeneration : 0;
  const fields = {
    vid,
    vidIndex: isNonNegInt(op.fields.vidIndex) ? op.fields.vidIndex : 0,
    positionSec: finiteNonNeg(op.fields.positionSec),
    durationSec: finiteNonNeg(op.fields.durationSec),
    completed: op.fields.completed === true,
    intent,
    resetGeneration,
  };
  if (intent === 'reset') {
    fields.positionSec = 0;
    fields.completed = false;
  }
  const ignoredFields = [];
  for (const key of Object.keys(op.fields)) {
    if (!PROGRESS_FIELDS.includes(key)) ignoredFields.push(key);
  }
  const extra = ignoredFields.length ? { ignoredFields } : {};
  const make = () => makeRecord({
    entity,
    entityId,
    fields: cloneValue(fields),
    dataVersion,
    updatedAt: op.updatedAt,
    deviceId: op.deviceId,
    opId: op.opId,
    tombstone: false,
  });

  if (!current) return result('applied', 'CREATED', make(), extra);

  const curGen = isNonNegInt(current.fields?.resetGeneration) ? current.fields.resetGeneration : 0;
  if (resetGeneration < curGen) return result('ignored', 'STALE_GENERATION', current, extra);
  if (resetGeneration > curGen) {
    if (intent !== 'reset') return result('ignored', 'GENERATION_NOT_ALLOWED', current, extra);
    return result('applied', 'NEW_GENERATION', make(), extra);
  }

  // 同代际
  if (op.baseVersion === current.dataVersion) return result('applied', 'CAUSAL', make(), extra);

  const curIntent = PROGRESS_INTENTS.includes(current.fields?.intent) ? current.fields.intent : 'sample';
  const incomingTier = INTENT_TIER[intent];
  const currentTier = INTENT_TIER[curIntent];
  if (incomingTier < currentTier) return result('ignored', 'INTENT_PRIORITY', current, extra);
  if (incomingTier > currentTier) return result('applied', 'WON_INTENT', make(), extra);

  if (intent === 'sample') {
    const incomingDone = fields.completed === true;
    const currentDone = current.fields?.completed === true;
    if (incomingDone && !currentDone) return result('applied', 'WON_COMPLETED', make(), extra);
    if (!incomingDone && currentDone) return result('ignored', 'COMPLETED_PRIORITY', current, extra);
  }

  if (compareOps(op, recordOp(current)) > 0) return result('applied', 'WON_ORDER', make(), extra);
  return result('ignored', 'STALE_OPERATION', current, extra);
}

// ===========================================================================
// resumePointer：独立 LWW（因果后继否则总排序）
//   fields = { vid, vidIndex, positionSec }
//   墓碑（tombstone:true）表示清除指针：活跃记录按因果/总排序删除；已删除记录只有
//   baseVersion >= 删除版本（已观察删除）的写入才能恢复。
// ===========================================================================

function sanitizeResumePointerFields(fields) {
  const ignored = [];
  const vid = stringField(fields.vid, 160);
  if (!vid) {
    for (const key of Object.keys(fields)) ignored.push(key);
    return { fields: null, ignoredFields: ignored };
  }
  const out = {
    vid,
    vidIndex: isNonNegInt(fields.vidIndex) ? fields.vidIndex : 0,
    positionSec: finiteNonNeg(fields.positionSec),
  };
  for (const key of Object.keys(fields)) {
    if (!RESUMEPOINTER_FIELDS.includes(key)) ignored.push(key);
  }
  return { fields: out, ignoredFields: ignored };
}

export function resolveResumePointerChange({ current, incoming, dataVersion, now, maxFutureSkewMs }) {
  const op = makeOp(incoming, now, maxFutureSkewMs);
  const entity = 'resumePointer';
  const entityId = incoming.entityId;

  if (op.tombstone) {
    if (!current) {
      const record = makeRecord({ entity, entityId, fields: {}, dataVersion, updatedAt: op.updatedAt, deviceId: op.deviceId, opId: op.opId, tombstone: true, deletedAt: now });
      return result('applied', 'DELETED', record);
    }
    if (current.tombstone) return result('ignored', 'ALREADY_TOMBSTONED', current);
    const causal = op.baseVersion === current.dataVersion;
    if (!causal && compareOps(op, recordOp(current)) <= 0) return result('ignored', 'STALE_OPERATION', current);
    const record = makeRecord({ entity, entityId, fields: cloneValue(current.fields), dataVersion, updatedAt: op.updatedAt, deviceId: op.deviceId, opId: op.opId, tombstone: true, deletedAt: now });
    return result('applied', 'DELETED', record);
  }

  const { fields, ignoredFields } = sanitizeResumePointerFields(op.fields);
  const extra = ignoredFields.length ? { ignoredFields } : {};
  if (!fields) return result('ignored', 'INVALID_FIELDS', current ?? null, extra);
  const make = () => makeRecord({ entity, entityId, fields: cloneValue(fields), dataVersion, updatedAt: op.updatedAt, deviceId: op.deviceId, opId: op.opId, tombstone: false });

  if (!current) return result('applied', 'CREATED', make(), extra);
  if (current.tombstone) {
    if (op.baseVersion >= current.dataVersion) return result('applied', 'RESTORED', make(), extra);
    return result('ignored', 'TOMBSTONED', current, extra);
  }
  const causal = op.baseVersion === current.dataVersion;
  if (causal) return result('applied', 'CAUSAL', make(), extra);
  if (compareOps(op, recordOp(current)) > 0) return result('applied', 'WON_ORDER', make(), extra);
  return result('ignored', 'STALE_OPERATION', current, extra);
}

// ===========================================================================
// settings：白名单字段逐字段合并；设备本地/未知字段忽略且不报错。
//   fields 可为嵌套对象（{ playback: { volume } }）或扁平点分键（{ 'playback.volume' }）；
//   记录中统一存为扁平点分键（与 SYNCABLE_SETTING_KEYS 一致），客户端读取时自行还原嵌套结构。
// ===========================================================================

function sanitizeSettingValue(key, value) {
  switch (key) {
    case 'locale': {
      const text = stringField(value, 64);
      return text && text.trim() !== '' ? text : undefined;
    }
    case 'theme':
    case 'playback.defaultQuality':
    case 'downloads.quality': {
      const text = stringField(value, 32);
      return text && text !== '' ? text : undefined;
    }
    case 'playback.autoNext':
    case 'notifications.enabled':
      return typeof value === 'boolean' ? value : undefined;
    case 'playback.volume':
      return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : undefined;
    default:
      return undefined;
  }
}

function sanitizeSettingsFields(rawFields) {
  const flat = [];
  const ignored = [];
  const { flat: rawFlat, ignored: flattenIgnored } = flattenSettings(rawFields);
  for (const item of flattenIgnored) ignored.push(item);
  for (const [path, value] of rawFlat) {
    const root = path.split('.')[0];
    if (DEVICE_LOCAL_SETTING_KEYS.includes(root)) {
      ignored.push(path); // 设备本地字段：直接忽略且不报错
      continue;
    }
    if (!SYNCABLE_SETTING_KEYS.includes(path)) {
      ignored.push(path);
      continue;
    }
    const sanitized = sanitizeSettingValue(path, value);
    if (sanitized === undefined) {
      ignored.push(path);
      continue;
    }
    flat.push([path, sanitized]);
  }
  const out = {};
  for (const [path, value] of flat) safeSet(out, path, value);
  return { fields: out, ignoredFields: ignored };
}

function flattenSettings(fields) {
  const flat = [];
  const ignored = [];
  const visit = (key, value, depth) => {
    if (depth > 4) {
      ignored.push(key);
      return;
    }
    if (isPlainObject(value)) {
      const keys = Object.keys(value);
      if (keys.length === 0) {
        ignored.push(key);
        return;
      }
      for (const sub of keys) {
        if (DANGEROUS_KEYS.has(sub)) {
          ignored.push(`${key}.${sub}`);
          continue;
        }
        visit(`${key}.${sub}`, value[sub], depth + 1);
      }
      return;
    }
    flat.push([key, value]);
  };
  for (const key of Object.keys(fields)) {
    if (DANGEROUS_KEYS.has(key)) {
      ignored.push(key);
      continue;
    }
    visit(key, fields[key], 1);
  }
  return { flat, ignored };
}

export function resolveSettingsChange({ current, incoming, dataVersion, now, maxFutureSkewMs }) {
  const op = makeOp(incoming, now, maxFutureSkewMs);
  const entity = 'settings';
  const entityId = incoming.entityId;
  if (op.tombstone) return result('ignored', 'TOMBSTONE_NOT_SUPPORTED', current ?? null);
  const { fields: inFields, ignoredFields } = sanitizeSettingsFields(op.fields);
  const extra = ignoredFields.length ? { ignoredFields } : {};
  if (Object.keys(inFields).length === 0) return result('ignored', 'NO_SYNCABLE_FIELDS', current ?? null, extra);

  if (!current) {
    const record = makeRecord({
      entity,
      entityId,
      fields: inFields,
      dataVersion,
      updatedAt: op.updatedAt,
      deviceId: op.deviceId,
      opId: op.opId,
      tombstone: false,
      fieldMeta: fieldMetaFromOp(op, inFields),
    });
    return result('applied', 'CREATED', record, extra);
  }
  const merged = mergeFieldsByMeta(current, op, inFields);
  return mergedOutcome({ entity, entityId, current, op, dataVersion, merged, ignoredFields, inCount: Object.keys(inFields).length });
}

// ===========================================================================
// device：仅允许设备写自己的记录（incoming.deviceId === entityId 中的 deviceId）
//   fields = { name, platform, osVersion, appVersion, buildNumber }（lastSeenAt 等可信字段由服务端维护）
// ===========================================================================

function sanitizeDeviceFields(fields) {
  const limits = { name: 120, platform: 32, osVersion: 64, appVersion: 64, buildNumber: 64 };
  const out = {};
  const ignored = [];
  for (const key of Object.keys(fields)) {
    if (Object.prototype.hasOwnProperty.call(limits, key)) {
      const text = stringField(fields[key], limits[key]);
      if (text !== undefined) safeSet(out, key, text);
      else ignored.push(key);
    } else {
      ignored.push(key);
    }
  }
  return { fields: out, ignoredFields: ignored };
}

export function resolveDeviceChange({ current, incoming, dataVersion, now, maxFutureSkewMs }) {
  const op = makeOp(incoming, now, maxFutureSkewMs);
  const entity = 'device';
  const entityId = incoming.entityId;
  const parsed = parseEntityId(entityId);
  if (!parsed || parsed.entity !== 'device') return result('ignored', 'ENTITY_ID_INVALID', current ?? null);
  if (op.deviceId !== parsed.deviceId) return result('ignored', 'DEVICE_MISMATCH', current ?? null);
  if (op.tombstone) return result('ignored', 'TOMBSTONE_NOT_SUPPORTED', current ?? null);

  const { fields: inFields, ignoredFields } = sanitizeDeviceFields(op.fields);
  const extra = ignoredFields.length ? { ignoredFields } : {};
  if (Object.keys(inFields).length === 0) return result('ignored', 'NO_CHANGE', current ?? null, extra);

  if (!current) {
    const record = makeRecord({
      entity,
      entityId,
      fields: inFields,
      dataVersion,
      updatedAt: op.updatedAt,
      deviceId: op.deviceId,
      opId: op.opId,
      tombstone: false,
      fieldMeta: fieldMetaFromOp(op, inFields),
    });
    return result('applied', 'CREATED', record, extra);
  }
  const merged = mergeFieldsByMeta(current, op, inFields);
  return mergedOutcome({ entity, entityId, current, op, dataVersion, merged, ignoredFields, inCount: Object.keys(inFields).length });
}

// ===========================================================================
// download：仅 owner 设备可写；剥离本机路径/地址/字节等敏感字段，只保留任务元数据摘要。
// ===========================================================================

// stripDownloadFields(fields) → { fields, stripped }
// allowed 字段按白名单保留；禁用字段（DOWNLOAD_FORBIDDEN_FIELDS）、未知字段、非法类型一律进入 stripped。
export function stripDownloadFields(fields) {
  const out = {};
  const stripped = [];
  if (!isPlainObject(fields)) return { fields: out, stripped: ['fields'] };
  for (const key of Object.keys(fields)) {
    if (DANGEROUS_KEYS.has(key) || !DOWNLOAD_ALLOWED_FIELDS.includes(key)) {
      stripped.push(key);
      continue;
    }
    const value = fields[key];
    let sanitized;
    if (key === 'seriesId' || key === 'episodeVid' || key === 'status' || key === 'errorCode' || key === 'completedByDeviceId') {
      sanitized = stringField(value, 160);
    } else if (key === 'title') {
      sanitized = stringField(value, 256);
    } else if (key === 'quality') {
      sanitized = stringField(value, 32);
    } else if (key === 'vidIndex') {
      sanitized = isNonNegInt(value) ? value : undefined;
    } else if (key === 'progress' || key === 'createdAt') {
      sanitized = typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    }
    if (sanitized === undefined) {
      stripped.push(key);
      continue;
    }
    safeSet(out, key, sanitized);
  }
  return { fields: out, stripped };
}

export function resolveDownloadChange({ current, incoming, dataVersion, now, maxFutureSkewMs }) {
  const op = makeOp(incoming, now, maxFutureSkewMs);
  const entity = 'download';
  const entityId = incoming.entityId;
  const parsed = parseEntityId(entityId);
  if (!parsed || parsed.entity !== 'download') return result('ignored', 'ENTITY_ID_INVALID', current ?? null);
  if (op.deviceId !== parsed.ownerDeviceId) return result('ignored', 'NOT_OWNER', current ?? null);

  const { fields: inFields, stripped } = stripDownloadFields(op.fields);
  const extra = stripped.length ? { ignoredFields: stripped } : {};

  if (op.tombstone) {
    if (!current) {
      const record = makeRecord({ entity, entityId, fields: {}, dataVersion, updatedAt: op.updatedAt, deviceId: op.deviceId, opId: op.opId, tombstone: true, deletedAt: now, fieldMeta: {} });
      return result('applied', 'TOMBSTONED', record, extra);
    }
    if (current.tombstone) return result('ignored', 'ALREADY_TOMBSTONED', current, extra);
    const causal = op.baseVersion === current.dataVersion;
    if (!causal && compareOps(op, recordOp(current)) <= 0) return result('ignored', 'STALE_OPERATION', current, extra);
    const record = makeRecord({ entity, entityId, fields: cloneValue(current.fields), dataVersion, updatedAt: op.updatedAt, deviceId: op.deviceId, opId: op.opId, tombstone: true, deletedAt: now, fieldMeta: materializeFieldMeta(current) });
    return result('applied', 'TOMBSTONED', record, extra);
  }

  if (Object.keys(inFields).length === 0) return result('ignored', 'NO_CHANGE', current ?? null, extra);

  if (!current) {
    const record = makeRecord({
      entity,
      entityId,
      fields: inFields,
      dataVersion,
      updatedAt: op.updatedAt,
      deviceId: op.deviceId,
      opId: op.opId,
      tombstone: false,
      fieldMeta: fieldMetaFromOp(op, inFields),
    });
    return result('applied', 'CREATED', record, extra);
  }

  if (current.tombstone) {
    if (op.baseVersion >= current.dataVersion) {
      const record = makeRecord({
        entity,
        entityId,
        fields: inFields,
        dataVersion,
        updatedAt: op.updatedAt,
        deviceId: op.deviceId,
        opId: op.opId,
        tombstone: false,
        fieldMeta: fieldMetaFromOp(op, inFields),
      });
      return result('applied', 'RESTORED', record, extra);
    }
    return result('ignored', 'TOMBSTONED', current, extra);
  }

  const merged = mergeFieldsByMeta(current, op, inFields);
  return mergedOutcome({ entity, entityId, current, op, dataVersion, merged, ignoredFields: stripped, inCount: Object.keys(inFields).length });
}

// ===========================================================================
// 统一入口
// resolveChange({ entity, current, incoming, dataVersion, now, maxFutureSkewMs? })
//   → { status:'applied'|'ignored', reason, record, ignoredFields?, changedFields? }
// - incoming 应已通过 validateChange；updatedAt 由本函数依据 now 重新规范化（不信任客户端预置的
//   normalizedUpdatedAt）。maxFutureSkewMs 默认 5 分钟。
// - applied 时 record 为新记录（并入参 dataVersion）；ignored 时 record 保持 current（或 null），
//   调用方不得为 ignored 分配新版本。本函数不修改任何入参。
// - 未知实体 → ignored / UNKNOWN_ENTITY（服务端应先校验拒绝）。
// ===========================================================================

const RESOLVERS = Object.freeze({
  library: resolveLibraryChange,
  watch: resolveWatchChange,
  playbackProgress: resolveProgressChange,
  resumePointer: resolveResumePointerChange,
  settings: resolveSettingsChange,
  device: resolveDeviceChange,
  download: resolveDownloadChange,
});

export function resolveChange(options = {}) {
  const { entity, current = null, incoming, dataVersion, now, maxFutureSkewMs } = options;
  if (!isPlainObject(incoming)) return { status: 'ignored', reason: 'INVALID_CHANGE', record: current ?? null };
  const name = typeof entity === 'string' ? entity : incoming.entity;
  const currentRecord = current ?? null;
  if (currentRecord && (currentRecord.entityId !== incoming.entityId || currentRecord.entity !== name)) {
    return { status: 'ignored', reason: 'ENTITY_MISMATCH', record: currentRecord };
  }
  const resolver = Object.prototype.hasOwnProperty.call(RESOLVERS, name) ? RESOLVERS[name] : null;
  if (!resolver) return { status: 'ignored', reason: 'UNKNOWN_ENTITY', record: currentRecord };
  // 基线版本 > 0 但当前不存在记录：客户端所基于的版本已不存在于服务端（墓碑已过保留期并被压缩）。
  // 删除前的离线修改不得复活记录（architecture §4.2/§4.4）；只有 baseVersion === 0 的新建才可创建记录。
  if (currentRecord === null && Number.isInteger(incoming.baseVersion) && incoming.baseVersion > 0) {
    return { status: 'ignored', reason: 'STALE_BASE', record: null };
  }
  return resolver({ current: currentRecord, incoming, dataVersion, now, maxFutureSkewMs });
}
