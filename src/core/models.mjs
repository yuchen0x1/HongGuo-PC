// 共享核心：实体归一化与稳定字符串 ID（docs/cross-platform-architecture.md §3.1、CONTRACTS §1）。
// 纯 ESM，无平台依赖。约定：
// - 所有归一化函数不抛异常、不修改入参；非对象输入按空对象处理，未知字段忽略，每次都返回新对象。
// - 所有 ID 一律字符串；数值字段非有限值回退 0 并做非负裁剪；时间戳为毫秒数（非有限或负数回退 0）。
// - 兼容读取少量既有仓库的 snake_case 别名（如 series_id / vid_index），但输出只使用规范字段名。

import { migrateSettings, normalizeQuality } from './settings.mjs';

export const PROGRESS_INTENTS = Object.freeze(['sample', 'seek', 'reset', 'explicit']);
export const DEFAULT_PROGRESS_INTENT = 'sample';

/** 下载任务状态枚举（其它状态名在归一化时按别名映射）。 */
export const DOWNLOAD_STATUSES = Object.freeze({
  PENDING: 'pending',
  DOWNLOADING: 'downloading',
  PAUSED: 'paused',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
});

const DOWNLOAD_STATUS_VALUES = Object.values(DOWNLOAD_STATUSES);
const DOWNLOAD_STATUS_ALIASES = Object.freeze({
  queued: 'pending',
  waiting: 'pending',
  active: 'downloading',
  running: 'downloading',
  stopped: 'paused',
  done: 'completed',
  success: 'completed',
  complete: 'completed',
  error: 'failed',
  canceled: 'cancelled',
});

const MAX_TIMESTAMP = 8.64e15; // ECMAScript Date 可表示的最大毫秒值
const HIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const pick = (object, keys) => {
  for (const key of keys) {
    const value = object[key];
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
};

/** 把任意 ID 值转成字符串（数字/大整数安全字符串化）；无法表示时返回空串。 */
export function toIdString(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'bigint') return value.toString();
  return '';
}

/** 文本归一化：仅字符串（数字转字符串），去除首尾空白并限制长度。 */
export function toText(value, maxLength = 300) {
  if (typeof value === 'string') return value.trim().slice(0, maxLength);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value).slice(0, maxLength);
  if (typeof value === 'bigint') return value.toString().slice(0, maxLength);
  return '';
}

/** 布尔归一化（确定性，不依赖隐式 truthy 规则以外的行为）。 */
export function toBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (!text) return false;
    return !['0', 'false', 'no', 'off', 'null', 'undefined'].includes(text);
  }
  return false;
}

/** 数值归一化：非有限值回退 fallback；数字字符串按有限数值解析。 */
export function toFiniteNumber(value, fallback = 0) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

/** 非负数值（秒/字节等）。 */
export function toNonNegativeNumber(value, fallback = 0) {
  return Math.max(0, toFiniteNumber(value, fallback));
}

/** 整数归一化并按 [min, max] 裁剪。 */
export function toInteger(value, { min = 0, max = Number.MAX_SAFE_INTEGER, fallback = 0 } = {}) {
  const number = toFiniteNumber(value, fallback);
  const floored = Math.floor(number);
  if (floored < min) return min;
  if (floored > max) return max;
  return floored;
}

/** 时间戳（毫秒）：有限非负数原样保留，其它回退 0。 */
export function toTimestamp(value) {
  const number = toFiniteNumber(value, 0);
  if (number <= 0) return 0;
  return Math.min(number, MAX_TIMESTAMP);
}

function uniqueIds(values) {
  const output = [];
  if (!Array.isArray(values)) return output;
  for (const value of values) {
    const id = toIdString(value);
    if (id && !output.includes(id)) output.push(id);
  }
  return output;
}

function normalizeCapabilityBag(value, depth = 0) {
  if (Array.isArray(value)) {
    const output = {};
    for (const entry of value) {
      const name = toText(entry, 64);
      if (name) output[name] = true;
    }
    return output;
  }
  if (!isRecord(value)) return {};
  const output = {};
  for (const key of Object.keys(value)) {
    if (HIDDEN_KEYS.has(key)) continue;
    const entry = value[key];
    if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
      if (depth < 2) output[key] = normalizeCapabilityBag(entry, depth + 1);
    } else {
      output[key] = toBoolean(entry);
    }
  }
  return output;
}

// ---------------------------------------------------------------------------
// 同步实体 ID
// ---------------------------------------------------------------------------

export function episodeKey(seriesId, vid) {
  return `series:${toIdString(seriesId)}:episode:${toIdString(vid)}`;
}

export function progressEntityId(seriesId, vid) {
  return episodeKey(seriesId, vid);
}

export function resumePointerEntityId(seriesId) {
  return `series:${toIdString(seriesId)}:resume`;
}

export function libraryEntityId(seriesId) {
  return `library:${toIdString(seriesId)}`;
}

export function watchEntityId(seriesId, vid) {
  return `watch:${toIdString(seriesId)}:${toIdString(vid)}`;
}

// ---------------------------------------------------------------------------
// 实体归一化
// ---------------------------------------------------------------------------

export function normalizeSeries(raw) {
  const source = isRecord(raw) ? raw : {};
  return {
    seriesId: toIdString(pick(source, ['seriesId', 'series_id'])),
    title: toText(pick(source, ['title']), 300),
    coverUrl: toText(pick(source, ['coverUrl', 'cover_url']), 2048),
    summary: toText(pick(source, ['summary', 'intro', 'description']), 4000),
    totalEpisodes: toInteger(pick(source, ['totalEpisodes', 'total_episodes']), { max: 10000000 }),
    sourceIds: uniqueIds(pick(source, ['sourceIds', 'source_ids'])),
    updatedAt: toTimestamp(pick(source, ['updatedAt', 'updated_at'])),
  };
}

export function normalizeEpisode(raw) {
  const source = isRecord(raw) ? raw : {};
  const access = toText(pick(source, ['access']), 32).toLowerCase();
  return {
    seriesId: toIdString(pick(source, ['seriesId', 'series_id'])),
    vid: toIdString(pick(source, ['vid', 'videoId', 'video_id'])),
    vidIndex: toInteger(pick(source, ['vidIndex', 'vid_index']), { max: 10000000 }),
    title: toText(pick(source, ['title']), 300),
    durationSec: toNonNegativeNumber(pick(source, ['durationSec', 'duration_sec', 'duration']), 0),
    access: access || 'unknown',
    sourceId: toIdString(pick(source, ['sourceId', 'source_id'])),
  };
}

export function normalizeSourceDescriptor(raw) {
  const source = isRecord(raw) ? raw : {};
  return {
    id: toIdString(pick(source, ['id'])),
    kind: toText(pick(source, ['kind']), 64).toLowerCase() || 'unknown',
    enabled: toBoolean(source.enabled),
    capabilities: normalizeCapabilityBag(source.capabilities),
    priority: toFiniteNumber(source.priority, 0),
  };
}

export function normalizeLibraryItem(raw) {
  const source = isRecord(raw) ? raw : {};
  return {
    seriesId: toIdString(pick(source, ['seriesId', 'series_id'])),
    title: toText(pick(source, ['title']), 300),
    coverUrl: toText(pick(source, ['coverUrl', 'cover_url']), 2048),
    favorite: toBoolean(source.favorite),
    followed: toBoolean(source.followed),
    managed: toBoolean(source.managed),
    tombstone: toBoolean(source.tombstone),
    updatedAt: toTimestamp(pick(source, ['updatedAt', 'updated_at'])),
  };
}

/** 归一化播放进度意图：仅 'sample' | 'seek' | 'reset' | 'explicit'，其它回退 'sample'。 */
export function normalizeProgressIntent(value) {
  const text = toText(value, 16).toLowerCase();
  return PROGRESS_INTENTS.includes(text) ? text : DEFAULT_PROGRESS_INTENT;
}

export function normalizePlaybackProgress(raw) {
  const source = isRecord(raw) ? raw : {};
  return {
    seriesId: toIdString(pick(source, ['seriesId', 'series_id'])),
    vid: toIdString(pick(source, ['vid', 'videoId', 'video_id'])),
    vidIndex: toInteger(pick(source, ['vidIndex', 'vid_index']), { max: 10000000 }),
    positionSec: toNonNegativeNumber(pick(source, ['positionSec', 'position_sec', 'position']), 0),
    durationSec: toNonNegativeNumber(pick(source, ['durationSec', 'duration_sec', 'duration']), 0),
    completed: toBoolean(source.completed),
    intent: normalizeProgressIntent(source.intent),
    resetGeneration: toInteger(pick(source, ['resetGeneration', 'reset_generation']), { max: 1000000000 }),
    updatedAt: toTimestamp(pick(source, ['updatedAt', 'updated_at'])),
    updatedBy: toIdString(pick(source, ['updatedBy', 'updated_by'])),
  };
}

export function normalizeWatchHistoryEntry(raw) {
  const source = isRecord(raw) ? raw : {};
  const seriesId = toIdString(pick(source, ['seriesId', 'series_id']));
  const lastVid = toIdString(pick(source, ['lastVid', 'last_vid', 'vid']));
  const lastVidIndex = toInteger(pick(source, ['lastVidIndex', 'last_vid_index', 'vidIndex']), { max: 10000000 });
  const progressSource = isRecord(source.progress) ? source.progress : {};
  const progress = normalizePlaybackProgress({
    ...progressSource,
    seriesId: toIdString(pick(progressSource, ['seriesId', 'series_id'])) || seriesId,
    vid: toIdString(pick(progressSource, ['vid', 'videoId', 'video_id'])) || lastVid,
    vidIndex: pick(progressSource, ['vidIndex', 'vid_index']) ?? lastVidIndex,
  });
  return {
    seriesId,
    lastVid,
    lastVidIndex,
    lastPlayedAt: toTimestamp(pick(source, ['lastPlayedAt', 'last_played_at'])),
    progress,
    source: toText(source.source, 32).toLowerCase() || 'local',
  };
}

/** 归一化下载任务状态（兼容既有 'stopped' / 'queued' 等别名）；未知值回退 'pending'。 */
export function normalizeDownloadStatus(value) {
  const text = toText(value, 32).toLowerCase();
  if (!text) return DOWNLOAD_STATUSES.PENDING;
  if (DOWNLOAD_STATUS_VALUES.includes(text)) return text;
  if (hasOwn(DOWNLOAD_STATUS_ALIASES, text)) return DOWNLOAD_STATUS_ALIASES[text];
  return DOWNLOAD_STATUSES.PENDING;
}

function normalizeBytes(raw, receivedFallback, totalFallback) {
  const source = isRecord(raw) ? raw : {};
  let received = toNonNegativeNumber(pick(source, ['received', 'receivedBytes', 'received_bytes', 'loaded']), receivedFallback);
  let total = toNonNegativeNumber(pick(source, ['total', 'totalBytes', 'total_bytes', 'size']), totalFallback);
  if (total === 0 && received > 0) total = received;
  if (total > 0) received = Math.min(received, total);
  return { received, total };
}

export function normalizeDownloadTask(raw) {
  const source = isRecord(raw) ? raw : {};
  const progress = Math.min(100, toNonNegativeNumber(pick(source, ['progress', 'percent']), 0));
  const topReceived = toNonNegativeNumber(pick(source, ['receivedBytes', 'received_bytes']), 0);
  const topTotal = toNonNegativeNumber(pick(source, ['totalBytes', 'total_bytes']), 0);
  let bytes;
  if (isRecord(source.bytes)) bytes = normalizeBytes(source.bytes, topReceived, topTotal);
  else if (typeof source.bytes === 'number' || (typeof source.bytes === 'string' && source.bytes.trim() !== '')) {
    bytes = normalizeBytes({ total: source.bytes }, topReceived, topTotal);
  } else bytes = normalizeBytes(null, topReceived, topTotal);
  const quality = normalizeQuality(pick(source, ['quality'])) || 'auto';
  return {
    id: toIdString(pick(source, ['id', 'taskId', 'task_id'])),
    seriesId: toIdString(pick(source, ['seriesId', 'series_id'])),
    episodeVid: toIdString(pick(source, ['episodeVid', 'episode_vid', 'vid'])),
    vidIndex: toInteger(pick(source, ['vidIndex', 'vid_index']), { max: 10000000 }),
    title: toText(pick(source, ['title']), 300),
    quality,
    status: normalizeDownloadStatus(source.status),
    progress: Math.round(progress * 100) / 100,
    bytes,
    errorCode: toText(pick(source, ['errorCode', 'error_code', 'error']), 64),
    destination: toText(source.destination, 1024),
    attempts: toInteger(source.attempts, { max: 1000 }),
    createdAt: toTimestamp(pick(source, ['createdAt', 'created_at'])),
    updatedAt: toTimestamp(pick(source, ['updatedAt', 'updated_at'])),
    tombstone: toBoolean(source.tombstone),
  };
}

/** 归一化用户设置（委托 settings.mjs 的版本化迁移，结果始终为当前 schema 完整设置）。 */
export function normalizeUserSettings(raw) {
  return migrateSettings(raw);
}

export function normalizeDeviceInfo(raw) {
  const source = isRecord(raw) ? raw : {};
  return {
    deviceId: toIdString(pick(source, ['deviceId', 'device_id'])),
    platform: toText(pick(source, ['platform']), 32).toLowerCase() || 'unknown',
    osVersion: toText(pick(source, ['osVersion', 'os_version']), 64),
    appVersion: toText(pick(source, ['appVersion', 'app_version']), 32),
    buildNumber: toText(pick(source, ['buildNumber', 'build_number']), 32),
    lastSeenAt: toTimestamp(pick(source, ['lastSeenAt', 'last_seen_at'])),
    name: toText(pick(source, ['name']), 80),
  };
}
