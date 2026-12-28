// HongGuo HarmonyOS NEXT — 共享数据模型（ArkTS）
// 字段与 docs/cross-platform-architecture.md §3.1 及 src/core/models.mjs 对齐。
// 原生移植尚未经 conformance/ 跨语言夹具验证；normalize* 函数负责把 JSON 缺失/类型不符的字段回退到默认值。

export enum PlaybackIntent {
  SAMPLE = 'sample',
  SEEK = 'seek',
  RESET = 'reset',
  EXPLICIT = 'explicit'
}

export class Series {
  seriesId: string = '';
  title: string = '';
  coverUrl: string = '';
  summary: string = '';
  totalEpisodes: number = 0;
  sourceIds: string[] = [];
  updatedAt: number = 0;
}

export class Episode {
  seriesId: string = '';
  vid: string = '';
  vidIndex: number = 0;
  title: string = '';
  durationSec: number = 0;
  access: string = 'unknown';
  sourceId: string = '';
}

export class LibraryItem {
  seriesId: string = '';
  title: string = '';
  coverUrl: string = '';
  favorite: boolean = false;
  followed: boolean = false;
  managed: boolean = false;
  tombstone: boolean = false;
  updatedAt: number = 0;
}

export class PlaybackProgress {
  seriesId: string = '';
  vid: string = '';
  vidIndex: number = 0;
  positionSec: number = 0;
  durationSec: number = 0;
  completed: boolean = false;
  intent: PlaybackIntent = PlaybackIntent.SAMPLE;
  resetGeneration: number = 0;
  updatedAt: number = 0;
  updatedBy: string = '';
}

export class PlaybackSettings {
  autoNext: boolean = true;
  defaultQuality: string = 'auto';
  volume: number = 1;
}

export class DownloadSettings {
  quality: string = 'auto';
}

export class NotificationSettings {
  enabled: boolean = true;
}

/**
 * 用户设置（仅共享/可同步字段）。
 * 设备本地设置（proxy、downloadDirectory、windowBounds、closeToTray、gpuSafeMode、zoomFactor、trayEnabled）
 * 不进入本模型，也不进入同步载荷；白名单键见 common/Theme.ets 之外的 SettingsRules 说明与 JS src/core/settings.mjs。
 */
export class UserSettings {
  schemaVersion: number = 1;
  locale: string = 'zh-CN';
  theme: string = 'system';
  playback: PlaybackSettings = new PlaybackSettings();
  downloads: DownloadSettings = new DownloadSettings();
  notifications: NotificationSettings = new NotificationSettings();
}

export class DeviceInfo {
  deviceId: string = '';
  platform: string = 'harmony';
  osVersion: string = '';
  appVersion: string = '';
  buildNumber: string = '';
  lastSeenAt: number = 0;
  name: string = '';
}

export class DownloadBytes {
  received: number = 0;
  total: number = 0;
}

export class DownloadTask {
  id: string = '';
  seriesId: string = '';
  episodeVid: string = '';
  vidIndex: number = 0;
  title: string = '';
  quality: string = 'auto';
  status: string = 'pending';
  progress: number = 0;
  /** 对齐 JS normalizeDownloadTask.bytes = { received, total }；仅本机使用，不进入同步载荷。 */
  bytes: DownloadBytes = new DownloadBytes();
  errorCode: string = '';
  /** 平台不透明描述；仅本机使用，不进入同步载荷。 */
  destination: string = '';
  attempts: number = 0;
  createdAt: number = 0;
  updatedAt: number = 0;
  tombstone: boolean = false;
}

/** 观看历史条目：progress 为 PlaybackProgress 对象（对齐 JS normalizeWatchHistoryEntry）。 */
export class WatchHistoryEntry {
  seriesId: string = '';
  lastVid: string = '';
  lastVidIndex: number = 0;
  lastPlayedAt: number = 0;
  progress: PlaybackProgress = new PlaybackProgress();
  source: string = 'local';
}

/** 同步变更信封（对齐 CONTRACTS §4 SyncChange；dataVersion 仅服务端回执分配）。 */
export class SyncChange {
  protocolVersion: string = '1.0';
  opId: string = '';
  entity: string = '';
  entityId: string = '';
  fields: Record<string, Object> = {};
  baseVersion: number = 0;
  dataVersion: number | undefined = undefined;
  updatedAt: number = 0;
  deviceId: string = '';
  tombstone: boolean = false;
}

// MARK: - 路由参数（router.pushUrl 的 params）

export class SeriesDetailParams {
  seriesId: string = '';
}

export class PlayerParams {
  seriesId: string = '';
  vid: string = '';
}

// MARK: - 归一化辅助（对齐 src/core/models.mjs / settings.mjs）

function asString(value: Object | undefined | null, fallback: string, maxLength: number = 300): string {
  if (typeof value === 'string') {
    return (value as string).trim().slice(0, maxLength);
  }
  if (typeof value === 'number' && Number.isFinite(value as number)) {
    return String(value as number).slice(0, maxLength);
  }
  return fallback;
}

function asNumber(value: Object | undefined | null, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value as number) ? value as number : fallback;
}

function asBoolean(value: Object | undefined | null, fallback: boolean): boolean {
  if (typeof value === 'boolean') {
    return value as boolean;
  }
  if (typeof value === 'number' && Number.isFinite(value as number)) {
    return (value as number) !== 0;
  }
  return fallback;
}

function asTimestamp(value: Object | undefined | null): number {
  const n: number = asNumber(value, 0);
  return n <= 0 ? 0 : Math.min(n, 8.64e15);
}

function asClampedInt(value: Object | undefined | null, upper: number): number {
  const n: number = asNumber(value, 0);
  if (!Number.isFinite(n)) {
    return 0;
  }
  return Math.min(upper, Math.max(0, Math.floor(n)));
}

export function normalizeSeries(raw: Series | null | undefined): Series {
  const out = new Series();
  if (!raw || typeof raw !== 'object') {
    return out;
  }
  out.seriesId = asString(raw.seriesId, '');
  out.title = asString(raw.title, '', 300);
  out.coverUrl = asString(raw.coverUrl, '', 2048);
  out.summary = asString(raw.summary, '', 4000);
  out.totalEpisodes = asClampedInt(raw.totalEpisodes, 10000000);
  if (Array.isArray(raw.sourceIds)) {
    const ids: string[] = [];
    raw.sourceIds.forEach((id: string) => {
      const trimmed: string = asString(id, '');
      if (trimmed.length > 0 && ids.indexOf(trimmed) < 0) {
        ids.push(trimmed);
      }
    });
    out.sourceIds = ids;
  }
  out.updatedAt = asTimestamp(raw.updatedAt);
  return out;
}

export function normalizeEpisode(raw: Episode | null | undefined): Episode {
  const out = new Episode();
  if (!raw || typeof raw !== 'object') {
    return out;
  }
  out.seriesId = asString(raw.seriesId, '');
  out.vid = asString(raw.vid, '');
  out.vidIndex = asClampedInt(raw.vidIndex, 10000000);
  out.title = asString(raw.title, '', 300);
  out.durationSec = Math.max(0, asNumber(raw.durationSec, 0));
  const access: string = asString(raw.access, '', 32).toLowerCase();
  out.access = access.length > 0 ? access : 'unknown';
  out.sourceId = asString(raw.sourceId, '');
  return out;
}

export function normalizeProgress(raw: PlaybackProgress | null | undefined): PlaybackProgress {
  const out = new PlaybackProgress();
  if (!raw || typeof raw !== 'object') {
    return out;
  }
  out.seriesId = asString(raw.seriesId, '');
  out.vid = asString(raw.vid, '');
  out.vidIndex = asClampedInt(raw.vidIndex, 10000000);
  out.positionSec = Math.max(0, asNumber(raw.positionSec, 0));
  out.durationSec = Math.max(0, asNumber(raw.durationSec, 0));
  out.completed = asBoolean(raw.completed, false) === true;
  out.intent = parseIntent(asString(raw.intent, PlaybackIntent.SAMPLE, 16).toLowerCase());
  out.resetGeneration = asClampedInt(raw.resetGeneration, 1000000000);
  out.updatedAt = asTimestamp(raw.updatedAt);
  out.updatedBy = asString(raw.updatedBy, '');
  return out;
}

export function parseIntent(value: string): PlaybackIntent {
  if (value === PlaybackIntent.SEEK) {
    return PlaybackIntent.SEEK;
  }
  if (value === PlaybackIntent.RESET) {
    return PlaybackIntent.RESET;
  }
  if (value === PlaybackIntent.EXPLICIT) {
    return PlaybackIntent.EXPLICIT;
  }
  return PlaybackIntent.SAMPLE;
}

/** 允许的主题（对齐 src/core/settings.mjs SUPPORTED_THEMES）。 */
const ALLOWED_THEMES: string[] = ['system', 'light', 'dark'];
/** 允许的清晰度（对齐 src/core/settings.mjs SUPPORTED_QUALITIES）。 */
const ALLOWED_QUALITIES: string[] = ['auto', '1080p', '720p', '480p', '360p'];
const DOWNLOAD_STATUS_VALUES: string[] = ['pending', 'downloading', 'paused', 'completed', 'failed', 'cancelled'];
const DOWNLOAD_STATUS_ALIASES: Record<string, string> = {
  'queued': 'pending', 'waiting': 'pending',
  'active': 'downloading', 'running': 'downloading',
  'stopped': 'paused',
  'done': 'completed', 'success': 'completed', 'complete': 'completed',
  'error': 'failed', 'canceled': 'cancelled'
};

function normalizeThemeValue(raw: string): string {
  const text = raw.trim().toLowerCase();
  return ALLOWED_THEMES.indexOf(text) >= 0 ? text : 'system';
}

function normalizeQualityValue(raw: string): string {
  const text = raw.trim().toLowerCase();
  return ALLOWED_QUALITIES.indexOf(text) >= 0 ? text : 'auto';
}

/** 对齐 JS normalizeLocale（BCP-47 风格，非法回退 null）。 */
export function normalizeLocaleValue(raw: string): string | undefined {
  const text: string = raw.trim().replace(/_/g, '-');
  if (text.length === 0 || text.length > 35) {
    return undefined;
  }
  const parts: string[] = text.split('-');
  const language: string = parts[0].toLowerCase();
  if (!/^[a-z]{2,3}$/.test(language)) {
    return undefined;
  }
  const normalized: string[] = [language];
  for (let i = 1; i < parts.length; i++) {
    const part: string = parts[i];
    if (!/^[a-z0-9]{2,8}$/i.test(part)) {
      return undefined;
    }
    if (i === 1 && /^[a-z]{2}$/i.test(part)) {
      normalized.push(part.toUpperCase());
    } else if (i === 1 && /^[a-z]{4}$/i.test(part)) {
      normalized.push(part.charAt(0).toUpperCase() + part.slice(1).toLowerCase());
    } else {
      normalized.push(part.toUpperCase());
    }
  }
  const joined: string = normalized.join('-');
  return /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$/.test(joined.toLowerCase()) ? joined : undefined;
}

export function normalizeDownloadStatus(raw: string): string {
  const text: string = raw.trim().toLowerCase();
  if (text.length === 0) {
    return 'pending';
  }
  if (DOWNLOAD_STATUS_VALUES.indexOf(text) >= 0) {
    return text;
  }
  const alias: string | undefined = DOWNLOAD_STATUS_ALIASES[text];
  return alias !== undefined ? alias : 'pending';
}

export function normalizeDownloadTask(raw: DownloadTask | null | undefined): DownloadTask {
  const out = new DownloadTask();
  if (!raw || typeof raw !== 'object') {
    return out;
  }
  out.id = asString(raw.id, '');
  out.seriesId = asString(raw.seriesId, '');
  out.episodeVid = asString(raw.episodeVid, '');
  out.vidIndex = asClampedInt(raw.vidIndex, 10000000);
  out.title = asString(raw.title, '', 300);
  out.quality = normalizeQualityValue(asString(raw.quality, 'auto', 32));
  out.status = normalizeDownloadStatus(asString(raw.status, 'pending', 32));
  const rawProgress: number = Math.min(100, Math.max(0, asNumber(raw.progress, 0)));
  out.progress = Math.round(rawProgress * 100) / 100;
  const received: number = Math.max(0, asNumber(raw.bytes ? raw.bytes.received : 0, 0));
  const total: number = Math.max(0, asNumber(raw.bytes ? raw.bytes.total : 0, 0));
  out.bytes.received = total > 0 ? Math.min(received, total) : received;
  out.bytes.total = total === 0 && received > 0 ? received : total;
  out.errorCode = asString(raw.errorCode, '', 64);
  out.destination = asString(raw.destination, '', 1024);
  out.attempts = asClampedInt(raw.attempts, 1000);
  out.createdAt = asTimestamp(raw.createdAt);
  out.updatedAt = asTimestamp(raw.updatedAt);
  out.tombstone = asBoolean(raw.tombstone, false) === true;
  return out;
}

export function normalizeSettings(raw: UserSettings | null | undefined): UserSettings {
  const out = new UserSettings();
  if (!raw || typeof raw !== 'object') {
    return out;
  }
  out.schemaVersion = 1;
  out.locale = normalizeLocaleValue(asString(raw.locale, 'zh-CN', 35)) ?? 'zh-CN';
  out.theme = normalizeThemeValue(asString(raw.theme, 'system'));
  out.playback = normalizePlaybackSettings(raw.playback);
  out.downloads = normalizeDownloadSettings(raw.downloads);
  out.notifications = normalizeNotificationSettings(raw.notifications);
  return out;
}

function normalizePlaybackSettings(raw: PlaybackSettings | null | undefined): PlaybackSettings {
  const out = new PlaybackSettings();
  if (!raw || typeof raw !== 'object') {
    return out;
  }
  out.autoNext = asBoolean(raw.autoNext, true);
  out.defaultQuality = normalizeQualityValue(asString(raw.defaultQuality, 'auto'));
  const volume = asNumber(raw.volume, 1);
  // 越界音量按默认 1 处理（对齐 JS normalizeVolume 返回 null 后回退默认值），合法值保留 3 位小数。
  out.volume = volume >= 0 && volume <= 1 ? Math.round(volume * 1000) / 1000 : 1;
  return out;
}

function normalizeDownloadSettings(raw: DownloadSettings | null | undefined): DownloadSettings {
  const out = new DownloadSettings();
  if (!raw || typeof raw !== 'object') {
    return out;
  }
  out.quality = normalizeQualityValue(asString(raw.quality, 'auto'));
  return out;
}

function normalizeNotificationSettings(raw: NotificationSettings | null | undefined): NotificationSettings {
  const out = new NotificationSettings();
  if (!raw || typeof raw !== 'object') {
    return out;
  }
  out.enabled = asBoolean(raw.enabled, true);
  return out;
}
