// 共享核心：下载任务协议（状态机、重试退避、并发槽规划、字段校验）。
// 字段与 docs/cross-platform-architecture.md §3.1 一致；文件写入/合并/校验工具由平台适配层提供。
// 纯 ESM：不读取系统时间（`at`/`now` 由事件传入），不使用 Math.random（退避抖动为基于任务 id 与尝试次数的纯哈希）。

import {
  DOWNLOAD_STATUSES,
  normalizeDownloadStatus,
  normalizeDownloadTask,
  toFiniteNumber,
  toIdString,
  toInteger,
  toNonNegativeNumber,
  toText,
} from './models.mjs';
import { normalizeQuality } from './settings.mjs';

export { DOWNLOAD_STATUSES };

export const DOWNLOAD_EVENTS = Object.freeze({
  START: 'start',
  PROGRESS: 'progress',
  PAUSE: 'pause',
  RESUME: 'resume',
  COMPLETE: 'complete',
  FAIL: 'fail',
  CANCEL: 'cancel',
  RETRY: 'retry',
  REMOVE: 'remove',
});

/** 平台执行的效果指令（纯数据）。 */
export const DOWNLOAD_EFFECTS = Object.freeze({
  RUN_TASK: 'run-task',
  HALT_TASK: 'halt-task',
  CANCEL_TASK: 'cancel-task',
  REMOVE_TASK: 'remove-task',
});

export const DEFAULT_DOWNLOAD_CONCURRENCY = 2;
export const DEFAULT_DOWNLOAD_MAX_ATTEMPTS = 3;
export const DEFAULT_DOWNLOAD_RETRY_BASE_MS = 1000;
export const DEFAULT_DOWNLOAD_RETRY_MAX_MS = 60000;

/** 明确不可自动重试的错误码（认证/参数/权限/能力/存储介质类）。未知或空错误码按可重试处理。 */
export const NON_RETRYABLE_DOWNLOAD_ERRORS = Object.freeze([
  'VALIDATION_ERROR',
  'NOT_FOUND',
  'PERMISSION_DENIED',
  'AUTH_REQUIRED',
  'UNSUPPORTED',
  'CAPABILITY_UNAVAILABLE',
  'QUALITY_UNAVAILABLE',
  'PROTOCOL_INCOMPATIBLE',
  'NOT_IMPLEMENTED',
]);

const TERMINAL_STATUSES = Object.freeze([DOWNLOAD_STATUSES.COMPLETED, DOWNLOAD_STATUSES.CANCELLED]);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function normalizeEvent(event) {
  if (typeof event === 'string') return { type: event.trim().toLowerCase(), data: {} };
  if (!isRecord(event)) return { type: '', data: {} };
  const rawType = event.type ?? event.name ?? event.event;
  return { type: toText(rawType, 64).toLowerCase(), data: event };
}

function reject(current, reason) {
  return { task: { ...current, bytes: { ...current.bytes } }, effects: [], accepted: false, reason };
}

function accept(current, patch, effects = []) {
  return { task: { ...current, ...patch, bytes: { ...(patch.bytes || current.bytes) } }, effects, accepted: true };
}

function eventTimestamp(data, fallback) {
  const raw = data.at ?? data.now ?? data.updatedAt;
  if (raw === undefined || raw === null) return fallback;
  const value = toFiniteNumber(raw, NaN);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function readBytesPatch(data, current) {
  const source = isRecord(data.bytes) ? data.bytes : {};
  const receivedRaw = data.receivedBytes ?? data.received_bytes ?? source.received;
  const totalRaw = data.totalBytes ?? data.total_bytes ?? source.total;
  let received = current.bytes.received;
  let total = current.bytes.total;
  if (receivedRaw !== undefined) received = toNonNegativeNumber(receivedRaw, received);
  if (totalRaw !== undefined) total = toNonNegativeNumber(totalRaw, total);
  if (total === 0 && received > 0) total = received;
  if (total > 0) received = Math.min(received, total);
  return { received, total };
}

/**
 * 下载任务状态迁移。纯函数，返回 { task, effects, accepted, reason? }。
 * 合法迁移：
 *   pending --start--> downloading（attempts+1，run-task）
 *   pending/downloading --pause--> paused（downloading 时 halt-task）
 *   paused --resume--> pending；failed/cancelled/paused --retry--> pending
 *   downloading --progress--> downloading；downloading --complete--> completed
 *   pending/downloading --fail--> failed（记录 errorCode）
 *   pending/downloading/paused/failed/cancelled --cancel--> cancelled（downloading 时 halt-task）
 *   任意非墓碑 --remove--> tombstone:true（进行中先 halt-task，再 remove-task）
 * 非法事件不改状态：accepted=false、effects=[]。墓碑任务只接受幂等 remove。
 */
export function transitionDownload(task, event) {
  const current = normalizeDownloadTask(task);
  const { type, data } = normalizeEvent(event);
  if (!current.id) return reject(current, 'invalid-task');
  if (!type) return reject(current, 'invalid-event');
  if (current.tombstone) {
    if (type === DOWNLOAD_EVENTS.REMOVE) return accept(current, {}, []);
    return reject(current, 'tombstoned');
  }
  const status = current.status;

  switch (type) {
    case DOWNLOAD_EVENTS.START: {
      if (status !== DOWNLOAD_STATUSES.PENDING) return reject(current, `invalid-transition:${status}->start`);
      const attempts = current.attempts + 1;
      return accept(current, {
        status: DOWNLOAD_STATUSES.DOWNLOADING,
        attempts,
        errorCode: '',
        updatedAt: eventTimestamp(data, current.updatedAt),
      }, [{
        type: DOWNLOAD_EFFECTS.RUN_TASK,
        taskId: current.id,
        seriesId: current.seriesId,
        episodeVid: current.episodeVid,
        quality: current.quality,
        destination: current.destination,
        attempt: attempts,
      }]);
    }

    case DOWNLOAD_EVENTS.PROGRESS: {
      if (status !== DOWNLOAD_STATUSES.DOWNLOADING) return reject(current, `invalid-transition:${status}->progress`);
      const bytes = readBytesPatch(data, current);
      let progress = current.progress;
      if (data.progress !== undefined) progress = clamp(toFiniteNumber(data.progress, progress), 0, 100);
      else if (bytes.total > 0) progress = clamp((bytes.received / bytes.total) * 100, 0, 100);
      return accept(current, {
        progress: Math.round(progress * 100) / 100,
        bytes,
        updatedAt: eventTimestamp(data, current.updatedAt),
      });
    }

    case DOWNLOAD_EVENTS.PAUSE: {
      if (status !== DOWNLOAD_STATUSES.PENDING && status !== DOWNLOAD_STATUSES.DOWNLOADING) {
        return reject(current, `invalid-transition:${status}->pause`);
      }
      const effects = status === DOWNLOAD_STATUSES.DOWNLOADING
        ? [{ type: DOWNLOAD_EFFECTS.HALT_TASK, taskId: current.id, reason: 'paused' }]
        : [];
      return accept(current, { status: DOWNLOAD_STATUSES.PAUSED, updatedAt: eventTimestamp(data, current.updatedAt) }, effects);
    }

    case DOWNLOAD_EVENTS.RESUME: {
      if (status !== DOWNLOAD_STATUSES.PAUSED) return reject(current, `invalid-transition:${status}->resume`);
      return accept(current, { status: DOWNLOAD_STATUSES.PENDING, updatedAt: eventTimestamp(data, current.updatedAt) });
    }

    case DOWNLOAD_EVENTS.COMPLETE: {
      if (status === DOWNLOAD_STATUSES.COMPLETED) return accept(current, {});
      if (status !== DOWNLOAD_STATUSES.DOWNLOADING) return reject(current, `invalid-transition:${status}->complete`);
      const bytes = readBytesPatch(data, current);
      if (bytes.total > 0) bytes.received = bytes.total;
      return accept(current, {
        status: DOWNLOAD_STATUSES.COMPLETED,
        progress: 100,
        bytes,
        errorCode: '',
        updatedAt: eventTimestamp(data, current.updatedAt),
      });
    }

    case DOWNLOAD_EVENTS.FAIL: {
      if (status !== DOWNLOAD_STATUSES.PENDING && status !== DOWNLOAD_STATUSES.DOWNLOADING) {
        return reject(current, `invalid-transition:${status}->fail`);
      }
      const code = toText(data.code ?? data.errorCode ?? data.error_code, 64) || 'INTERNAL';
      return accept(current, {
        status: DOWNLOAD_STATUSES.FAILED,
        errorCode: code,
        updatedAt: eventTimestamp(data, current.updatedAt),
      });
    }

    case DOWNLOAD_EVENTS.CANCEL: {
      if (status === DOWNLOAD_STATUSES.CANCELLED) return accept(current, {});
      if (status === DOWNLOAD_STATUSES.COMPLETED) return reject(current, `invalid-transition:${status}->cancel`);
      const effects = status === DOWNLOAD_STATUSES.DOWNLOADING
        ? [{ type: DOWNLOAD_EFFECTS.HALT_TASK, taskId: current.id, reason: 'cancelled' }]
        : [];
      return accept(current, { status: DOWNLOAD_STATUSES.CANCELLED, updatedAt: eventTimestamp(data, current.updatedAt) }, effects);
    }

    case DOWNLOAD_EVENTS.RETRY: {
      const allowed = [DOWNLOAD_STATUSES.FAILED, DOWNLOAD_STATUSES.CANCELLED, DOWNLOAD_STATUSES.PAUSED];
      if (!allowed.includes(status)) return reject(current, `invalid-transition:${status}->retry`);
      return accept(current, { status: DOWNLOAD_STATUSES.PENDING, errorCode: '', updatedAt: eventTimestamp(data, current.updatedAt) });
    }

    case DOWNLOAD_EVENTS.REMOVE: {
      const effects = [];
      if (status === DOWNLOAD_STATUSES.DOWNLOADING) effects.push({ type: DOWNLOAD_EFFECTS.HALT_TASK, taskId: current.id, reason: 'removed' });
      effects.push({ type: DOWNLOAD_EFFECTS.REMOVE_TASK, taskId: current.id, seriesId: current.seriesId, episodeVid: current.episodeVid });
      const nextStatus = status === DOWNLOAD_STATUSES.DOWNLOADING || status === DOWNLOAD_STATUSES.PENDING
        ? DOWNLOAD_STATUSES.CANCELLED
        : status;
      return accept(current, { tombstone: true, status: nextStatus, updatedAt: eventTimestamp(data, current.updatedAt) }, effects);
    }

    default:
      return reject(current, `unknown-event:${type}`);
  }
}

function hash32(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * 确定性退避延迟（毫秒）：指数增长（base * 2^(attempt-1)）后乘以抖动系数 0.5–1.0，
 * 抖动系数由 FNV-1a(taskId + '#' + attempt) 决定；结果不超过 maxDelayMs。
 * 同一任务/尝试次数在任何平台、任何时刻都得到相同延迟。
 */
export function downloadRetryDelay(taskId, attempt, options = {}) {
  const opts = isRecord(options) ? options : {};
  const baseDelayMs = clamp(toFiniteNumber(opts.baseDelayMs, DEFAULT_DOWNLOAD_RETRY_BASE_MS), 0, 600000);
  const maxDelayMs = clamp(toFiniteNumber(opts.maxDelayMs, DEFAULT_DOWNLOAD_RETRY_MAX_MS), 0, 3600000);
  const ordinal = clamp(toInteger(attempt, { min: 1, max: 32, fallback: 1 }), 1, 32);
  const exponential = Math.min(maxDelayMs, baseDelayMs * 2 ** (ordinal - 1));
  const fraction = hash32(`${toIdString(taskId)}#${ordinal}`) / 4294967296;
  const jittered = Math.round(exponential * (0.5 + 0.5 * fraction));
  return Math.max(0, Math.min(maxDelayMs, jittered));
}

/**
 * 规划失败任务是否自动重试（纯函数）。返回 { retry, delayMs, attempt, failedAttempts, maxAttempts, reason }。
 * - 仅 failed 状态可自动重试；墓碑、非 failed、不可重试错误码、达到最大尝试次数均返回 retry:false 与原因。
 * - attempt 为下一次（将要进行的）尝试序号；delayMs 由 downloadRetryDelay(task.id, 已失败次数) 给出。
 */
export function planDownloadRetry(task, options = {}) {
  const opts = isRecord(options) ? options : {};
  const maxAttempts = clamp(toInteger(opts.maxAttempts, { min: 1, max: 100, fallback: DEFAULT_DOWNLOAD_MAX_ATTEMPTS }), 1, 100);
  if (!isRecord(task)) return { retry: false, delayMs: 0, attempt: 0, failedAttempts: 0, maxAttempts, reason: 'INVALID_TASK' };
  const normalized = normalizeDownloadTask(task);
  if (normalized.tombstone) return { retry: false, delayMs: 0, attempt: normalized.attempts, failedAttempts: normalized.attempts, maxAttempts, reason: 'TOMBSTONE' };
  if (normalized.status !== DOWNLOAD_STATUSES.FAILED) {
    return { retry: false, delayMs: 0, attempt: normalized.attempts, failedAttempts: normalized.attempts, maxAttempts, reason: 'NOT_FAILED' };
  }
  if (normalized.errorCode && NON_RETRYABLE_DOWNLOAD_ERRORS.includes(normalized.errorCode)) {
    return { retry: false, delayMs: 0, attempt: normalized.attempts, failedAttempts: normalized.attempts, maxAttempts, reason: 'NON_RETRYABLE_ERROR' };
  }
  if (normalized.attempts >= maxAttempts) {
    return { retry: false, delayMs: 0, attempt: normalized.attempts, failedAttempts: normalized.attempts, maxAttempts, reason: 'MAX_ATTEMPTS' };
  }
  const failedAttempts = Math.max(1, normalized.attempts);
  const delayMs = downloadRetryDelay(normalized.id, failedAttempts, opts);
  return { retry: true, delayMs, attempt: normalized.attempts + 1, failedAttempts, maxAttempts, reason: 'RETRY' };
}

/** 是否应自动重试（planDownloadRetry 的布尔投影）。 */
export function shouldRetryDownload(task, options = {}) {
  return planDownloadRetry(task, options).retry;
}

/**
 * 规划并发槽：统计进行中（downloading）任务，返回可启动的 pending 任务 id（按 createdAt 升序、id 升序稳定排序）。
 * 不修改 tasks。options.concurrency 缺省 2，裁剪到 [0, 64]。
 * @returns {{ concurrency: number, activeCount: number, freeSlots: number, start: string[], waiting: string[], pendingCount: number }}
 */
export function planDownloadSlots(tasks, options = {}) {
  const opts = isRecord(options) ? options : {};
  const concurrency = clamp(toInteger(opts.concurrency, { min: 0, max: 64, fallback: DEFAULT_DOWNLOAD_CONCURRENCY }), 0, 64);
  const list = Array.isArray(tasks) ? tasks : [];
  let activeCount = 0;
  const pending = [];
  const seen = new Set();
  for (let index = 0; index < list.length; index += 1) {
    const task = normalizeDownloadTask(list[index]);
    if (task.tombstone) continue;
    if (task.status === DOWNLOAD_STATUSES.DOWNLOADING) activeCount += 1;
    if (task.status !== DOWNLOAD_STATUSES.PENDING || !task.id || seen.has(task.id)) continue;
    seen.add(task.id);
    pending.push({ task, index });
  }
  pending.sort((a, b) => {
    if (a.task.createdAt !== b.task.createdAt) return a.task.createdAt - b.task.createdAt;
    if (a.task.id !== b.task.id) return a.task.id < b.task.id ? -1 : 1;
    return a.index - b.index;
  });
  const freeSlots = Math.max(0, concurrency - activeCount);
  const start = pending.slice(0, freeSlots).map(entry => entry.task.id);
  const waiting = pending.slice(freeSlots).map(entry => entry.task.id);
  return { concurrency, activeCount, freeSlots, start, waiting, pendingCount: pending.length };
}

/**
 * 校验下载任务字段（严格模式：不接受越界/类型错误的原始值，不做静默裁剪）。不抛异常。
 * 检查：id/seriesId/episodeVid 非空；quality 受支持；status 为已知状态（含别名）；progress ∈ [0,100]；
 * bytes/receivedBytes/totalBytes 为非负有限数且 received ≤ total；attempts 为非负整数；时间戳为非负有限数。
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateDownloadTask(raw) {
  if (!isRecord(raw)) return { valid: false, errors: ['download task must be a plain object'] };
  const errors = [];
  if (!toIdString(raw.id ?? raw.taskId ?? raw.task_id)) errors.push('id: required non-empty string');
  if (!toIdString(raw.seriesId ?? raw.series_id)) errors.push('seriesId: required non-empty string');
  if (!toIdString(raw.episodeVid ?? raw.episode_vid ?? raw.vid)) errors.push('episodeVid: required non-empty string');
  if (raw.quality !== undefined && normalizeQuality(raw.quality) === null) errors.push('quality: unsupported value');
  if (raw.status !== undefined) {
    if (typeof raw.status !== 'string') errors.push('status: must be a string');
    else {
      const text = raw.status.trim().toLowerCase();
      const knownAliases = ['queued', 'waiting', 'active', 'running', 'stopped', 'done', 'success', 'complete', 'error', 'canceled'];
      if (!Object.values(DOWNLOAD_STATUSES).includes(text) && !knownAliases.includes(text)) errors.push('status: unsupported value');
    }
  }
  if (raw.progress !== undefined) {
    if (typeof raw.progress !== 'number' || !Number.isFinite(raw.progress) || raw.progress < 0 || raw.progress > 100) {
      errors.push('progress: must be a number between 0 and 100');
    }
  }
  const checkBytes = (value, label) => {
    if (value === undefined || value === null) return;
    if (!isRecord(value)) {
      errors.push(`${label}: must be an object with received/total`);
      return;
    }
    for (const key of ['received', 'total']) {
      if (value[key] === undefined) continue;
      if (typeof value[key] !== 'number' || !Number.isFinite(value[key]) || value[key] < 0) errors.push(`${label}.${key}: must be a non-negative finite number`);
    }
    if (typeof value.received === 'number' && typeof value.total === 'number' && value.total > 0 && value.received > value.total) {
      errors.push(`${label}: received must not exceed total`);
    }
  };
  if (raw.bytes !== undefined) {
    if (isRecord(raw.bytes)) checkBytes(raw.bytes, 'bytes');
    else if (typeof raw.bytes !== 'number' || !Number.isFinite(raw.bytes) || raw.bytes < 0) errors.push('bytes: must be a non-negative number or object');
  }
  for (const [alias, label] of [['receivedBytes', 'receivedBytes'], ['received_bytes', 'received_bytes'], ['totalBytes', 'totalBytes'], ['total_bytes', 'total_bytes']]) {
    if (raw[alias] === undefined) continue;
    if (typeof raw[alias] !== 'number' || !Number.isFinite(raw[alias]) || raw[alias] < 0) errors.push(`${label}: must be a non-negative finite number`);
  }
  if (typeof raw.receivedBytes === 'number' && typeof raw.totalBytes === 'number' && raw.totalBytes > 0 && raw.receivedBytes > raw.totalBytes) {
    errors.push('receivedBytes: must not exceed totalBytes');
  }
  if (raw.attempts !== undefined && (!Number.isInteger(raw.attempts) || raw.attempts < 0)) errors.push('attempts: must be a non-negative integer');
  for (const key of ['createdAt', 'created_at', 'updatedAt', 'updated_at']) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] !== 'number' || !Number.isFinite(raw[key]) || raw[key] < 0) errors.push(`${key}: must be a non-negative finite number`);
  }
  if (raw.tombstone !== undefined && typeof raw.tombstone !== 'boolean') errors.push('tombstone: must be a boolean');
  return { valid: errors.length === 0, errors };
}

/** 任务是否处于终态（completed / cancelled）。 */
export function isTerminalDownloadStatus(status) {
  return TERMINAL_STATUSES.includes(normalizeDownloadStatus(status));
}
