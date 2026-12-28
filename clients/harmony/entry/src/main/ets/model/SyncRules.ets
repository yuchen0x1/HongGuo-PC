// HongGuo HarmonyOS NEXT — 同步关键不变量纯规则镜像（ArkTS）
// 事实来源：src/core/sync/protocol.mjs、src/core/sync/conflict.mjs、server/sync/index.mjs、
//           conformance/sync/*.json 与 .local/analysis/wave1/CONTRACTS.md §4。
// 用途：离线预检与排序/代际/墓碑/快照防复活/下载敏感字段剥离保持与共享契约一致。
// 本文件不替代服务端裁决；NEXT 端同步引擎尚未接入，未编译、未运行 conformance 夹具。

import { PlaybackIntent, PlaybackProgress, SyncChange } from './Models';

export const SYNC_PROTOCOL_VERSION: string = '1.0';
/** 与 JS MAX_FUTURE_SKEW_MS 一致（5 分钟）。 */
export const MAX_FUTURE_SKEW_MS: number = 5 * 60 * 1000;
/** 与 server/sync/index.mjs tombstoneRetentionMs 默认值一致（180 天）。 */
export const TOMBSTONE_RETENTION_MS: number = 180 * 24 * 3600 * 1000;

/** 与 JS SYNC_ENTITIES 顺序一致。 */
export const SYNC_ENTITIES: string[] = [
  'library', 'playbackProgress', 'resumePointer', 'watch', 'settings', 'device', 'download'
];

/** 与 JS SYNCABLE_SETTING_KEYS 一致（顺序即契约顺序）。 */
export const SYNCABLE_SETTING_KEYS: string[] = [
  'locale',
  'theme',
  'playback.autoNext',
  'playback.defaultQuality',
  'playback.volume',
  'downloads.quality',
  'notifications.enabled'
];

/** 与 JS DEVICE_LOCAL_SETTING_KEYS 一致（不同步）。 */
export const DEVICE_LOCAL_SETTING_KEYS: string[] = [
  'proxy',
  'downloadDirectory',
  'windowBounds',
  'closeToTray',
  'gpuSafeMode',
  'zoomFactor',
  'trayEnabled',
  'deviceLocal'
];

/** 与 JS DOWNLOAD_ALLOWED_FIELDS 一致。 */
export const DOWNLOAD_ALLOWED_FIELDS: string[] = [
  'seriesId', 'episodeVid', 'vidIndex', 'title', 'quality', 'status',
  'progress', 'errorCode', 'completedByDeviceId', 'createdAt'
];

/** 与 JS DOWNLOAD_FORBIDDEN_FIELDS 一致（即使出现在载荷中也必须剥离）。 */
export const DOWNLOAD_FORBIDDEN_FIELDS: string[] = [
  'destination', 'path', 'url', 'headers', 'bytesLocal', 'localPath', 'filePath',
  'savePath', 'directory', 'uri', 'signedUrl', 'sourceUrl', 'playlistUrl',
  'segmentUrls', 'cookie', 'token', 'authorization', 'bytes'
];

export class SyncOpKey {
  normalizedUpdatedAt: number = 0;
  deviceId: string = '';
  opId: string = '';
}

export class DeviceAckStatus {
  deviceId: string = '';
  revoked: boolean = false;
  ackCursor: number = 0;
}

export class StripDownloadResult {
  fields: Record<string, Object> = {};
  stripped: string[] = [];
}

export class ProgressRecord {
  fields: PlaybackProgress = new PlaybackProgress();
  dataVersion: number = 0;
  updatedAt: number = 0;
  deviceId: string = '';
  lastOpId: string = '';
}

export class ProgressDecision {
  status: string = 'ignored';
  reason: string = '';
  record: PlaybackProgress | undefined = undefined;
}

/** 对齐 JS normalizeUpdatedAt：非有限/<=0 → 0；> now+skew → now；否则原值。 */
export function normalizeUpdatedAt(updatedAt: number, now: number, maxFutureSkewMs: number = MAX_FUTURE_SKEW_MS): number {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) {
    return 0;
  }
  const safeNow: number = Number.isFinite(now) ? now : 0;
  const skew: number = Number.isFinite(maxFutureSkewMs) && maxFutureSkewMs >= 0
    ? maxFutureSkewMs : MAX_FUTURE_SKEW_MS;
  return updatedAt > safeNow + skew ? safeNow : updatedAt;
}

/** 按 UTF-16 码元字典序比较（对齐 JS `<`；返回 -1 / 0 / 1）。 */
export function compareUTF16(a: string, b: string): number {
  const len: number = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const ca: number = a.charCodeAt(i);
    const cb: number = b.charCodeAt(i);
    if (ca !== cb) {
      return ca < cb ? -1 : 1;
    }
  }
  if (a.length === b.length) {
    return 0;
  }
  return a.length < b.length ? -1 : 1;
}

/** 总排序 (normalizedUpdatedAt, deviceId, opId) 升序；>0 表示 a 胜。 */
export function compareOps(a: SyncOpKey, b: SyncOpKey): number {
  if (a.normalizedUpdatedAt !== b.normalizedUpdatedAt) {
    return a.normalizedUpdatedAt < b.normalizedUpdatedAt ? -1 : 1;
  }
  const deviceOrder: number = compareUTF16(a.deviceId, b.deviceId);
  if (deviceOrder !== 0) {
    return deviceOrder;
  }
  return compareUTF16(a.opId, b.opId);
}

/** 意图优先级（对齐 conflict.mjs INTENT_TIER：reset=3, seek/explicit=2, sample=1）。 */
export function intentTier(intent: PlaybackIntent): number {
  if (intent === PlaybackIntent.RESET) {
    return 3;
  }
  if (intent === PlaybackIntent.SEEK || intent === PlaybackIntent.EXPLICIT) {
    return 2;
  }
  return 1;
}

/** 墓碑回收双条件：满 180 天 + 所有未撤销设备 ackCursor >= 墓碑 dataVersion。 */
export function canReclaimTombstone(
  deletedAt: number,
  now: number,
  tombstoneDataVersion: number,
  devices: DeviceAckStatus[],
  retentionMs: number = TOMBSTONE_RETENTION_MS
): boolean {
  if (!Number.isFinite(deletedAt) || !Number.isFinite(now) || now - deletedAt < retentionMs) {
    return false;
  }
  for (let i = 0; i < devices.length; i++) {
    if (!devices[i].revoked && devices[i].ackCursor < tombstoneDataVersion) {
      return false;
    }
  }
  return true;
}

/** baseVersion > 0 且快照缺实体 → 丢弃（STALE_BASE，防复活）。 */
export function shouldDiscardOnSnapshotMissing(baseVersion: number): boolean {
  return baseVersion > 0;
}

/** 墓碑恢复条件：只有已观察删除（baseVersion >= 删除时 dataVersion）可恢复。 */
export function canRestoreAfterTombstone(baseVersion: number, tombstoneDataVersion: number): boolean {
  return baseVersion >= tombstoneDataVersion;
}

function jsSlice(text: string, maxUnits: number): string {
  return text.length <= maxUnits ? text : text.substring(0, maxUnits);
}

/** 剥离下载同步载荷的本机/敏感字段（对齐 conflict.mjs stripDownloadFields）。 */
export function stripDownloadFields(fields: Record<string, Object>): StripDownloadResult {
  const result: StripDownloadResult = new StripDownloadResult();
  const keys: string[] = Object.keys(fields);
  for (let i = 0; i < keys.length; i++) {
    const key: string = keys[i];
    if (DOWNLOAD_ALLOWED_FIELDS.indexOf(key) < 0 || DOWNLOAD_FORBIDDEN_FIELDS.indexOf(key) >= 0) {
      result.stripped.push(key);
      continue;
    }
    const value: Object = fields[key];
    let sanitized: Object | undefined = undefined;
    if (key === 'seriesId' || key === 'episodeVid' || key === 'status' || key === 'errorCode' || key === 'completedByDeviceId') {
      if (typeof value === 'string') {
        sanitized = jsSlice(value as string, 160);
      }
    } else if (key === 'title') {
      if (typeof value === 'string') {
        sanitized = jsSlice(value as string, 256);
      }
    } else if (key === 'quality') {
      if (typeof value === 'string') {
        sanitized = jsSlice(value as string, 32);
      }
    } else if (key === 'vidIndex') {
      if (typeof value === 'number' && Number.isFinite(value as number) && (value as number) >= 0 && Math.floor(value as number) === (value as number)) {
        sanitized = value;
      }
    } else if (key === 'progress' || key === 'createdAt') {
      if (typeof value === 'number' && Number.isFinite(value as number)) {
        sanitized = value;
      }
    }
    if (sanitized !== undefined) {
      result.fields[key] = sanitized as Object;
    } else {
      result.stripped.push(key);
    }
  }
  return result;
}

function readNumber(fields: Record<string, Object>, key: string): number {
  const value: Object = fields[key];
  if (typeof value === 'number' && Number.isFinite(value as number)) {
    return value as number;
  }
  return 0;
}

function readBool(fields: Record<string, Object>, key: string): boolean {
  const value: Object = fields[key];
  return typeof value === 'boolean' && (value as boolean) === true;
}

function readString(fields: Record<string, Object>, key: string): string {
  const value: Object = fields[key];
  return typeof value === 'string' ? value as string : '';
}

function parseIntentText(raw: string): PlaybackIntent {
  if (raw === 'seek') {
    return PlaybackIntent.SEEK;
  }
  if (raw === 'reset') {
    return PlaybackIntent.RESET;
  }
  if (raw === 'explicit') {
    return PlaybackIntent.EXPLICIT;
  }
  return PlaybackIntent.SAMPLE;
}

/** 纯函数镜像 resolveProgressChange（playbackProgress 代际 / 意图 / 总排序裁决）。 */
export function resolveProgressDecision(
  current: ProgressRecord | undefined,
  incoming: SyncChange,
  baseVersion: number,
  now: number
): ProgressDecision {
  const result: ProgressDecision = new ProgressDecision();
  if (incoming.tombstone) {
    result.reason = 'TOMBSTONE_NOT_SUPPORTED';
    return result;
  }
  const rawIntent: string = readString(incoming.fields, 'intent').toLowerCase();
  const intent: PlaybackIntent = parseIntentText(rawIntent);
  const rawGen: number = readNumber(incoming.fields, 'resetGeneration');
  const resetGeneration: number = rawGen >= 0 ? Math.floor(rawGen) : 0;
  const fields: PlaybackProgress = new PlaybackProgress();
  fields.seriesId = readString(incoming.fields, 'seriesId');
  fields.vid = readString(incoming.fields, 'vid');
  fields.vidIndex = Math.max(0, Math.floor(readNumber(incoming.fields, 'vidIndex')));
  fields.positionSec = Math.max(0, readNumber(incoming.fields, 'positionSec'));
  fields.durationSec = Math.max(0, readNumber(incoming.fields, 'durationSec'));
  fields.completed = readBool(incoming.fields, 'completed');
  fields.intent = intent;
  fields.resetGeneration = resetGeneration;
  if (intent === PlaybackIntent.RESET) {
    fields.positionSec = 0;
    fields.completed = false;
  }
  if (current === undefined) {
    result.status = 'applied';
    result.reason = 'CREATED';
    result.record = fields;
    return result;
  }
  const curGen: number = current.fields.resetGeneration;
  if (resetGeneration < curGen) {
    result.reason = 'STALE_GENERATION';
    return result;
  }
  if (resetGeneration > curGen) {
    if (intent !== PlaybackIntent.RESET) {
      result.reason = 'GENERATION_NOT_ALLOWED';
      return result;
    }
    result.status = 'applied';
    result.reason = 'NEW_GENERATION';
    result.record = fields;
    return result;
  }
  // 同代际
  if (baseVersion === current.dataVersion) {
    result.status = 'applied';
    result.reason = 'CAUSAL';
    result.record = fields;
    return result;
  }
  const incomingTier: number = intentTier(intent);
  const currentTier: number = intentTier(current.fields.intent);
  if (incomingTier < currentTier) {
    result.reason = 'INTENT_PRIORITY';
    return result;
  }
  if (incomingTier > currentTier) {
    result.status = 'applied';
    result.reason = 'WON_INTENT';
    result.record = fields;
    return result;
  }
  if (intent === PlaybackIntent.SAMPLE) {
    if (fields.completed && !current.fields.completed) {
      result.status = 'applied';
      result.reason = 'WON_COMPLETED';
      result.record = fields;
      return result;
    }
    if (!fields.completed && current.fields.completed) {
      result.reason = 'COMPLETED_PRIORITY';
      return result;
    }
  }
  const incomingKey: SyncOpKey = new SyncOpKey();
  incomingKey.normalizedUpdatedAt = normalizeUpdatedAt(incoming.updatedAt, now);
  incomingKey.deviceId = incoming.deviceId;
  incomingKey.opId = incoming.opId;
  const currentKey: SyncOpKey = new SyncOpKey();
  currentKey.normalizedUpdatedAt = normalizeUpdatedAt(current.updatedAt, now);
  currentKey.deviceId = current.deviceId;
  currentKey.opId = current.lastOpId;
  if (compareOps(incomingKey, currentKey) > 0) {
    result.status = 'applied';
    result.reason = 'WON_ORDER';
    result.record = fields;
  } else {
    result.reason = 'STALE_OPERATION';
  }
  return result;
}
