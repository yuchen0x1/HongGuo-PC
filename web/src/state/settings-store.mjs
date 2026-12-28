// 本机设置存储：调用 src/core/settings.mjs 的默认值/补丁/迁移/同步投影规则。
// 持久化 key：`hongguo.web.v1.settings.v1`，载荷 `{ schemaVersion: 1, savedAt, settings }`。
// 只保存可同步白名单内字段；设备本地字段（proxy、downloadDirectory 等）由 core 忽略，网页版也不提供。
import {
  DEFAULT_SETTINGS,
  SETTINGS_SCHEMA_VERSION,
  applySettingsPatch,
  migrateSettings,
  pickSyncableSettings,
  validateSettingsPatch,
} from '../../../src/core/settings.mjs';

export const SETTINGS_STORAGE_KEY = 'settings.v1';

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function defaultSettings() {
  return migrateSettings(DEFAULT_SETTINGS);
}

function hydrate(stored) {
  try {
    if (!isRecord(stored)) return defaultSettings();
    // 兼容直接存 settings 对象的旧形态
    const raw = isRecord(stored.settings) ? stored.settings : stored;
    return migrateSettings(raw);
  } catch {
    return defaultSettings();
  }
}

export function createSettingsStore({ storage, clock = () => Date.now() } = {}) {
  if (!storage || typeof storage.getJson !== 'function' || typeof storage.setJson !== 'function') {
    throw new TypeError('createSettingsStore 需要 createSafeStorage() 生成的 storage');
  }

  let settings = hydrate(storage.getJson(SETTINGS_STORAGE_KEY, null));
  const listeners = new Set();

  function emit() {
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch {
        /* 订阅者异常不影响存储 */
      }
    }
  }

  function persist(next) {
    return storage.setJson(SETTINGS_STORAGE_KEY, {
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      savedAt: clock(),
      settings: next,
    });
  }

  function applyPatch(patch) {
    let next;
    try {
      next = applySettingsPatch(settings, patch, { now: clock() });
    } catch {
      return { ok: false, error: { code: 'VALIDATION_ERROR', message: '设置内容无效，未保存' } };
    }
    const result = persist(next);
    if (!result || result.ok !== true) {
      return { ok: false, error: { code: 'STORAGE_ERROR', message: (result && result.message) || '本机存储写入失败' } };
    }
    settings = next;
    emit();
    return { ok: true, settings };
  }

  function reset() {
    const next = defaultSettings();
    const result = persist(next);
    if (!result || result.ok !== true) {
      return { ok: false, error: { code: 'STORAGE_ERROR', message: (result && result.message) || '本机存储写入失败' } };
    }
    settings = next;
    emit();
    return { ok: true, settings };
  }

  function reload() {
    settings = hydrate(storage.getJson(SETTINGS_STORAGE_KEY, null));
    emit();
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function getSnapshot() {
    return settings;
  }

  function get() {
    return settings;
  }

  function pickSyncable() {
    return pickSyncableSettings(settings);
  }

  function validatePatch(patch) {
    return validateSettingsPatch(patch);
  }

  return {
    subscribe,
    getSnapshot,
    get,
    reload,
    applyPatch,
    reset,
    pickSyncable,
    validatePatch,
  };
}
