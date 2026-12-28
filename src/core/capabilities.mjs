// 共享核心：平台能力声明与查询（UI 按能力呈现/禁用功能，不按 navigator.userAgent 或 process.platform 猜测）。
// 纯 ESM；能力对象是纯数据，默认全部为 false（保守：未声明即不可用）。

import { ERROR_CODES, fail, ok } from './result.mjs';

export const CAPABILITY_DOMAINS = Object.freeze({
  downloads: Object.freeze(['background', 'serverQueue', 'pauseResume']),
  playback: Object.freeze(['compatTranscode', 'systemMediaControls', 'casting', 'pictureInPicture', 'backgroundAudio']),
  storage: Object.freeze(['secure', 'localFiles']),
  sync: Object.freeze(['available']),
  notifications: Object.freeze(['local', 'push']),
  update: Object.freeze(['inApp']),
  account: Object.freeze(['official']),
});

/** 所有已知能力路径（点分），便于遍历/测试。 */
export const CAPABILITY_KEYS = Object.freeze(
  Object.keys(CAPABILITY_DOMAINS).flatMap(domain => CAPABILITY_DOMAINS[domain].map(key => `${domain}.${key}`)),
);

/** 默认能力（全部 false，深度冻结）。 */
export const DEFAULT_CAPABILITIES = Object.freeze(
  Object.keys(CAPABILITY_DOMAINS).reduce((accumulator, domain) => {
    const bag = {};
    for (const key of CAPABILITY_DOMAINS[domain]) bag[key] = false;
    accumulator[domain] = Object.freeze(bag);
    return accumulator;
  }, {}),
);

const HIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function toBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    return Boolean(text) && !['0', 'false', 'no', 'off'].includes(text);
  }
  return false;
}

function cloneShallow(value) {
  if (Array.isArray(value)) return value.map(entry => (isRecord(entry) ? { ...entry } : entry));
  if (isRecord(value)) {
    const output = {};
    for (const key of Object.keys(value)) {
      if (HIDDEN_KEYS.has(key)) continue;
      output[key] = isRecord(value[key]) ? cloneShallow(value[key]) : value[key];
    }
    return output;
  }
  return value;
}

function cloneDefaults() {
  const output = {};
  for (const domain of Object.keys(CAPABILITY_DOMAINS)) output[domain] = { ...DEFAULT_CAPABILITIES[domain] };
  return output;
}

function setPath(target, path, value) {
  const parts = Array.isArray(path) ? path : String(path).split('.').filter(Boolean);
  if (parts.length === 0) return;
  const last = parts[parts.length - 1];
  if (HIDDEN_KEYS.has(last) || parts.some(part => HIDDEN_KEYS.has(part))) return;
  let cursor = target;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const part = parts[index];
    if (!isRecord(cursor[part])) cursor[part] = {};
    cursor = cursor[part];
  }
  cursor[last] = value;
}

function getPath(target, path) {
  if (!isRecord(target) && !Array.isArray(target)) return undefined;
  const parts = Array.isArray(path) ? path : String(path).split('.').filter(Boolean);
  let cursor = target;
  for (const part of parts) {
    if (cursor === null || cursor === undefined || HIDDEN_KEYS.has(part)) return undefined;
    if (typeof cursor !== 'object' || !Object.prototype.hasOwnProperty.call(cursor, part)) return undefined;
    cursor = cursor[part];
  }
  return cursor;
}

/**
 * 基于默认值创建能力对象：已知域内的布尔能力默认 false，overrides 浅合并覆盖；
 * 未知域/未知子字段原样保留（浅拷贝），不修改 overrides。
 * 支持三种覆盖写法：嵌套 { playback: { compatTranscode: true } }、扁平点分 { 'playback.compatTranscode': true }、
 * 以及 architecture 中出现的顶层别名 systemMediaControls（映射到 playback.systemMediaControls）。
 * @param {object} [overrides]
 */
export function createCapabilities(overrides = {}) {
  const output = cloneDefaults();
  if (!isRecord(overrides)) return output;
  for (const key of Object.keys(overrides)) {
    if (HIDDEN_KEYS.has(key)) continue;
    const value = overrides[key];
    if (key === 'systemMediaControls' && typeof value === 'boolean') {
      output.playback.systemMediaControls = value;
      continue;
    }
    if (key.indexOf('.') > 0) {
      setPath(output, key, typeof value === 'boolean' ? value : toBoolean(value));
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(CAPABILITY_DOMAINS, key)) {
      const domain = output[key];
      if (isRecord(value)) {
        for (const childKey of Object.keys(value)) {
          if (HIDDEN_KEYS.has(childKey)) continue;
          const childValue = value[childKey];
          if (typeof childValue === 'boolean') domain[childKey] = childValue;
          else if (Object.prototype.hasOwnProperty.call(domain, childKey) && typeof domain[childKey] === 'boolean') domain[childKey] = toBoolean(childValue);
          else domain[childKey] = cloneShallow(childValue);
        }
      } else if (typeof value === 'boolean') {
        // 布尔域简写（如 { downloads: true }）不猜测语义，保留原值到 _enabled 不动；忽略。
      }
      continue;
    }
    output[key] = cloneShallow(value);
  }
  return output;
}

/** 读取能力原始值；路径不存在返回 undefined。path 可为 'playback.compatTranscode' 或 ['playback','compatTranscode']。 */
export function getCapability(capabilities, path) {
  const value = getPath(capabilities, path);
  return typeof value === 'boolean' ? value : false;
}

/** 能力是否明确为 true（缺失/非布尔/false 均为 false）。 */
export function hasCapability(capabilities, path) {
  return getPath(capabilities, path) === true;
}

/**
 * 断言能力可用：可用返回 ok(true)；不可用返回统一失败信封
 * （ERROR_CODES.CAPABILITY_UNAVAILABLE，details.capability 为路径），不抛出异常。
 */
export function requireCapability(capabilities, path, message) {
  const label = Array.isArray(path) ? path.join('.') : String(path);
  if (hasCapability(capabilities, path)) return ok(true);
  return fail(ERROR_CODES.CAPABILITY_UNAVAILABLE, message || `当前设备不支持能力：${label}`, { retryable: false, details: { capability: label } });
}

/** 返回覆盖了单个能力的新能力对象（不修改入参）。 */
export function withCapability(capabilities, path, value = true) {
  const next = createCapabilities(capabilities);
  setPath(next, path, toBoolean(value));
  return next;
}

/** 列出所有为 true 的已知能力路径（按 CAPABILITY_KEYS 顺序）。 */
export function listEnabledCapabilities(capabilities) {
  return CAPABILITY_KEYS.filter(path => hasCapability(capabilities, path));
}
