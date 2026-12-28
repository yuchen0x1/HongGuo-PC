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
  access: string = '';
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

export class DownloadTask {
  id: string = '';
  seriesId: string = '';
  episodeVid: string = '';
  vidIndex: number = 0;
  title: string = '';
  quality: string = 'auto';
  status: string = 'queued';
  progress: number = 0;
  bytes: number = 0;
  errorCode: string = '';
  /** 平台不透明描述；仅本机使用，不进入同步载荷。 */
  destination: string = '';
  attempts: number = 0;
  createdAt: number = 0;
  updatedAt: number = 0;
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

// MARK: - 归一化辅助

function asString(value: string | undefined | null, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: number | undefined | null, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asBoolean(value: boolean | undefined | null, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function normalizeSeries(raw: Series | null | undefined): Series {
  const out = new Series();
  if (!raw || typeof raw !== 'object') {
    return out;
  }
  out.seriesId = asString(raw.seriesId, '');
  out.title = asString(raw.title, '');
  out.coverUrl = asString(raw.coverUrl, '');
  out.summary = asString(raw.summary, '');
  out.totalEpisodes = asNumber(raw.totalEpisodes, 0);
  if (Array.isArray(raw.sourceIds)) {
    const ids: string[] = [];
    raw.sourceIds.forEach((id: string) => {
      if (typeof id === 'string') {
        ids.push(id);
      }
    });
    out.sourceIds = ids;
  }
  out.updatedAt = asNumber(raw.updatedAt, 0);
  return out;
}

export function normalizeEpisode(raw: Episode | null | undefined): Episode {
  const out = new Episode();
  if (!raw || typeof raw !== 'object') {
    return out;
  }
  out.seriesId = asString(raw.seriesId, '');
  out.vid = asString(raw.vid, '');
  out.vidIndex = asNumber(raw.vidIndex, 0);
  out.title = asString(raw.title, '');
  out.durationSec = asNumber(raw.durationSec, 0);
  out.access = asString(raw.access, '');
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
  out.vidIndex = asNumber(raw.vidIndex, 0);
  out.positionSec = Math.max(0, asNumber(raw.positionSec, 0));
  out.durationSec = Math.max(0, asNumber(raw.durationSec, 0));
  out.completed = asBoolean(raw.completed, false);
  const rawIntent: string = typeof raw.intent === 'string' ? raw.intent.trim().toLowerCase() : PlaybackIntent.SAMPLE;
  out.intent = parseIntent(rawIntent);
  out.resetGeneration = Math.min(1000000000, Math.max(0, Math.floor(asNumber(raw.resetGeneration, 0))));
  out.updatedAt = asNumber(raw.updatedAt, 0) > 0 ? Math.min(asNumber(raw.updatedAt, 0), 8.64e15) : 0;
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

function normalizeThemeValue(raw: string): string {
  const text = raw.trim().toLowerCase();
  return ALLOWED_THEMES.indexOf(text) >= 0 ? text : 'system';
}

function normalizeQualityValue(raw: string): string {
  const text = raw.trim().toLowerCase();
  return ALLOWED_QUALITIES.indexOf(text) >= 0 ? text : 'auto';
}

export function normalizeSettings(raw: UserSettings | null | undefined): UserSettings {
  const out = new UserSettings();
  if (!raw || typeof raw !== 'object') {
    return out;
  }
  out.schemaVersion = 1;
  const locale = asString(raw.locale, 'zh-CN').trim();
  out.locale = locale.length > 0 ? locale : 'zh-CN';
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
