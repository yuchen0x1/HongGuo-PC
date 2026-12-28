// 共享核心：用户设置（默认值、可同步白名单、校验、补丁应用、同步投影、版本迁移）。
// 纯 ESM；不依赖 Node / 浏览器 / Electron；不读取系统时间（`now` 仅作为兼容签名参数）。
// 规则归属见 docs/cross-platform-architecture.md 3.2：
//   白名单键、类型校验、迁移函数、默认值、可同步/设备本地分类在 core。

export const SETTINGS_SCHEMA_VERSION = 1;

/** 受支持的清晰度取值（在线播放与下载共用）。 */
export const SUPPORTED_QUALITIES = Object.freeze(['auto', '1080p', '720p', '480p', '360p']);
/** 受支持的主题取值。 */
export const SUPPORTED_THEMES = Object.freeze(['system', 'light', 'dark']);
/** 音量允许范围（0 = 静音，1 = 100%）。 */
export const VOLUME_RANGE = Object.freeze({ min: 0, max: 1 });

/** 默认设置（深度冻结）。字段与 CONTRACTS §1 一致。 */
export const DEFAULT_SETTINGS = Object.freeze({
  schemaVersion: SETTINGS_SCHEMA_VERSION,
  locale: 'zh-CN',
  theme: 'system',
  playback: Object.freeze({ autoNext: true, defaultQuality: 'auto', volume: 1 }),
  downloads: Object.freeze({ quality: 'auto' }),
  notifications: Object.freeze({ enabled: true }),
});

/** 设备本地字段：不同步、不进入 pickSyncableSettings、applySettingsPatch 直接忽略。 */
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

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function firstValue(...candidates) {
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate !== null) return candidate;
  }
  return undefined;
}

/** 归一化 BCP-47 风格的 locale（如 'zh-cn' → 'zh-CN'）；无效返回 null。 */
export function normalizeLocale(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/_/g, '-');
  if (!text || text.length > 35) return null;
  const parts = text.split('-');
  const language = parts[0].toLowerCase();
  if (!/^[a-z]{2,3}$/.test(language)) return null;
  const rest = parts.slice(1).map((part, index) => {
    if (!/^[a-z0-9]{2,8}$/i.test(part)) return null;
    if (index === 0 && /^[a-z]{2}$/i.test(part)) return part.toUpperCase();
    if (index === 0 && /^[a-z]{4}$/i.test(part)) return part[0].toUpperCase() + part.slice(1).toLowerCase();
    return part.toUpperCase();
  });
  if (rest.some(part => part === null)) return null;
  const normalized = [language, ...rest].join('-');
  return /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$/.test(normalized.toLowerCase()) ? normalized : null;
}

/** 归一化主题；无效返回 null。 */
export function normalizeTheme(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  return SUPPORTED_THEMES.includes(text) ? text : null;
}

/** 归一化清晰度（'720P' → '720p'）；无效返回 null。 */
export function normalizeQuality(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  return SUPPORTED_QUALITIES.includes(text) ? text : null;
}

function normalizeVolume(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < VOLUME_RANGE.min || value > VOLUME_RANGE.max) return null;
  return Math.round(value * 1000) / 1000;
}

// 可同步字段定义（顺序即 SYNCABLE_SETTING_KEYS 顺序）。valid 判断原始补丁值，coerce 产生落库值。
const FIELD_DEFS = Object.freeze([
  Object.freeze({ path: 'locale', valid: value => normalizeLocale(value) !== null, coerce: normalizeLocale }),
  Object.freeze({ path: 'theme', valid: value => normalizeTheme(value) !== null, coerce: normalizeTheme }),
  Object.freeze({ path: 'playback.autoNext', valid: value => typeof value === 'boolean', coerce: value => value }),
  Object.freeze({ path: 'playback.defaultQuality', valid: value => normalizeQuality(value) !== null, coerce: normalizeQuality }),
  Object.freeze({ path: 'playback.volume', valid: value => normalizeVolume(value) !== null, coerce: normalizeVolume }),
  Object.freeze({ path: 'downloads.quality', valid: value => normalizeQuality(value) !== null, coerce: normalizeQuality }),
  Object.freeze({ path: 'notifications.enabled', valid: value => typeof value === 'boolean', coerce: value => value }),
]);

/** 可同步设置键白名单（点分路径，扁平表示）。 */
export const SYNCABLE_SETTING_KEYS = Object.freeze(FIELD_DEFS.map(def => def.path));

function readField(patch, path) {
  const parts = path.split('.');
  let cursor = patch;
  let present = true;
  for (const part of parts) {
    if (isRecord(cursor) && hasOwn(cursor, part)) {
      cursor = cursor[part];
      if (cursor === undefined) {
        present = false;
        break;
      }
    } else {
      present = false;
      break;
    }
  }
  if (present) return { present: true, value: cursor };
  // 也接受扁平的 'playback.autoNext' 形式（同步层按字段合并时常用）。
  if (parts.length > 1 && hasOwn(patch, path) && patch[path] !== undefined) {
    return { present: true, value: patch[path] };
  }
  return { present: false, value: undefined };
}

function writeField(target, path, value) {
  const parts = path.split('.');
  if (parts.length === 1) {
    target[parts[0]] = value;
    return;
  }
  if (!isRecord(target[parts[0]])) target[parts[0]] = {};
  target[parts[0]][parts[1]] = value;
}

/**
 * 校验设置补丁：只对可同步白名单字段做类型/范围校验。
 * 未知字段与设备本地字段被忽略（不报错），用于向后兼容；容器类型错误会报告。
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateSettingsPatch(patch) {
  if (!isRecord(patch)) return { valid: false, errors: ['settings patch must be a plain object'] };
  const errors = [];
  for (const container of ['playback', 'downloads', 'notifications']) {
    if (hasOwn(patch, container) && patch[container] !== undefined && patch[container] !== null && !isRecord(patch[container])) {
      errors.push(`${container}: must be an object`);
    }
  }
  for (const def of FIELD_DEFS) {
    const found = readField(patch, def.path);
    if (!found.present) continue;
    if (!def.valid(found.value)) errors.push(`${def.path}: invalid value`);
  }
  return { valid: errors.length === 0, errors };
}

function clonePlain(value, depth = 0, stack = []) {
  if (value === null) return null;
  const kind = typeof value;
  if (kind === 'string' || kind === 'boolean') return value;
  if (kind === 'number') return Number.isFinite(value) ? value : null;
  if (kind !== 'object') return undefined;
  if (depth >= 6) return undefined;
  if (stack.includes(value)) return undefined;
  stack.push(value);
  let output;
  if (Array.isArray(value)) {
    output = [];
    for (const item of value.slice(0, 100)) {
      const cloned = clonePlain(item, depth + 1, stack);
      if (cloned !== undefined) output.push(cloned);
    }
  } else {
    output = {};
    const keys = Object.keys(value).slice(0, 100);
    for (const key of keys) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      let entry;
      try {
        entry = value[key];
      } catch {
        continue; // 读取抛错的属性（异常 getter）直接跳过，保证迁移不抛异常
      }
      const cloned = clonePlain(entry, depth + 1, stack);
      if (cloned !== undefined) output[key] = cloned;
    }
  }
  stack.pop();
  return output;
}

function cloneSettings(settings) {
  const output = {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    locale: settings.locale,
    theme: settings.theme,
    playback: {
      autoNext: settings.playback.autoNext,
      defaultQuality: settings.playback.defaultQuality,
      volume: settings.playback.volume,
    },
    downloads: { quality: settings.downloads.quality },
    notifications: { enabled: settings.notifications.enabled },
  };
  if (hasOwn(settings, 'metadata')) {
    const metadata = clonePlain(settings.metadata);
    if (metadata !== undefined) output.metadata = metadata;
  }
  return output;
}

function toVersion(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.floor(value));
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Math.max(0, Math.floor(Number(value)));
  return 0;
}

/**
 * 把任意来源（旧版 data.json / localStorage / 同步快照）的设置迁移为当前 schema。
 * - 版本缺失按 0 处理并执行 v0→v1 旧扁平字段兼容；更高版本按当前版本读取已知字段。
 * - 非法字段回退默认值；未知顶层字段忽略；`metadata` 对象保留一份深拷贝。
 * - 幂等：migrateSettings(migrateSettings(x)) 与 migrateSettings(x) 深相等；不修改入参。
 */
export function migrateSettings(raw) {
  const source = isRecord(raw) ? raw : {};
  const declared = toVersion(firstValue(source.schemaVersion, source.schema_version));
  const version = Math.min(declared, SETTINGS_SCHEMA_VERSION);
  const legacy = version < 1;
  const playbackSrc = isRecord(source.playback) ? source.playback : {};
  const downloadsSrc = isRecord(source.downloads) ? source.downloads : {};
  const notificationsSrc = isRecord(source.notifications) ? source.notifications : {};
  const legacyValue = (nested, ...flat) => (legacy ? firstValue(nested, ...flat) : firstValue(nested));

  const autoNextRaw = legacyValue(playbackSrc.autoNext, source.autoNext, source.auto_next, source.playbackAutoNext, source.playback_auto_next);
  const defaultQualityRaw = legacyValue(playbackSrc.defaultQuality, playbackSrc.quality, source.defaultQuality, source.default_quality, source.onlineQuality, source.online_quality);
  const volumeRaw = legacyValue(playbackSrc.volume, source.volume);
  const downloadQualityRaw = legacyValue(downloadsSrc.quality, source.downloadQuality, source.download_quality, source.quality);
  const notificationsEnabledRaw = legacyValue(
    notificationsSrc.enabled,
    source.notificationsEnabled,
    source.notifications_enabled,
    typeof source.notifications === 'boolean' ? source.notifications : undefined,
  );

  const next = {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    locale: normalizeLocale(source.locale) || DEFAULT_SETTINGS.locale,
    theme: normalizeTheme(source.theme) || DEFAULT_SETTINGS.theme,
    playback: {
      autoNext: typeof autoNextRaw === 'boolean' ? autoNextRaw : DEFAULT_SETTINGS.playback.autoNext,
      defaultQuality: normalizeQuality(defaultQualityRaw) || DEFAULT_SETTINGS.playback.defaultQuality,
      volume: normalizeVolume(volumeRaw) ?? DEFAULT_SETTINGS.playback.volume,
    },
    downloads: {
      quality: normalizeQuality(downloadQualityRaw) || DEFAULT_SETTINGS.downloads.quality,
    },
    notifications: {
      enabled: typeof notificationsEnabledRaw === 'boolean' ? notificationsEnabledRaw : DEFAULT_SETTINGS.notifications.enabled,
    },
  };
  if (isRecord(source.metadata)) {
    const metadata = clonePlain(source.metadata);
    if (isRecord(metadata)) next.metadata = metadata;
  }
  return next;
}

/**
 * 应用设置补丁：返回新的完整设置对象，不修改 current / patch。
 * 只应用白名单内合法字段；未知字段、设备本地字段与非法值被忽略。支持嵌套与点分扁平两种写法（嵌套优先）。
 * `options.now` 为兼容保留参数，当前设置模型不保存更新时间。
 */
export function applySettingsPatch(current, patch = {}, options = {}) {
  void options;
  const next = cloneSettings(migrateSettings(current));
  if (!isRecord(patch)) return next;
  for (const def of FIELD_DEFS) {
    const found = readField(patch, def.path);
    if (!found.present || !def.valid(found.value)) continue;
    writeField(next, def.path, def.coerce(found.value));
  }
  return next;
}

/** 提取仅含可同步白名单字段的新对象（嵌套结构，与设置同形），设备本地与 metadata 不进入。 */
export function pickSyncableSettings(settings) {
  const normalized = migrateSettings(settings);
  return {
    locale: normalized.locale,
    theme: normalized.theme,
    playback: {
      autoNext: normalized.playback.autoNext,
      defaultQuality: normalized.playback.defaultQuality,
      volume: normalized.playback.volume,
    },
    downloads: { quality: normalized.downloads.quality },
    notifications: { enabled: normalized.notifications.enabled },
  };
}

/** 可同步设置的扁平表示（点分键 → 原始值），便于同步载荷逐字段合并。 */
export function flattenSyncableSettings(settings) {
  const syncable = pickSyncableSettings(settings);
  const flat = {};
  for (const def of FIELD_DEFS) {
    let cursor = syncable;
    for (const part of def.path.split('.')) cursor = cursor[part];
    flat[def.path] = cursor;
  }
  return flat;
}
