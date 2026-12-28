// 本机存储安全封装：localStorage 可能不可用（隐私模式 / 配额已满 / 被策略禁用），
// 所有读写都必须捕获异常；JSON 解析失败回退到调用方提供的默认值。
// 命名空间前缀固定为 `hongguo.web.v1.`，与具体 key（如 `library.v1`、`settings.v1`）组合后落盘。
// 不在模块顶层访问 window / localStorage；Node 单测可注入 fake backend。

export const STORAGE_PREFIX = 'hongguo.web.v1.';

/** 内存后端（Node 单测 / 隐私模式下 localStorage 不可用时的兜底，不会持久化）。 */
export function createMemoryBackend(initial = {}) {
  const map = new Map();
  if (initial && typeof initial === 'object') {
    for (const [key, value] of Object.entries(initial)) map.set(key, String(value));
  }
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    key(index) {
      const keys = Array.from(map.keys());
      return index >= 0 && index < keys.length ? keys[index] : null;
    },
    get length() {
      return map.size;
    },
  };
}

/** 尝试获取浏览器 localStorage；不可用（访问抛错或写入探测失败）时退回内存后端。 */
export function createBrowserBackend() {
  try {
    const candidate = globalThis.localStorage;
    if (!candidate || typeof candidate.getItem !== 'function' || typeof candidate.setItem !== 'function') {
      return createMemoryBackend();
    }
    const probeKey = `${STORAGE_PREFIX}__probe__`;
    candidate.setItem(probeKey, '1');
    candidate.removeItem(probeKey);
    return candidate;
  } catch {
    return createMemoryBackend();
  }
}

/**
 * @param {{ backend?: { getItem(k:string): string|null, setItem(k:string,v:string): void, removeItem(k:string): void }, prefix?: string }} options
 */
export function createSafeStorage({ backend, prefix = STORAGE_PREFIX } = {}) {
  const resolved = backend || createBrowserBackend();
  const namespace = typeof prefix === 'string' ? prefix : STORAGE_PREFIX;
  const fullKey = (key) => `${namespace}${key}`;

  function getItem(key) {
    try {
      const value = resolved.getItem(fullKey(key));
      return typeof value === 'string' ? value : null;
    } catch {
      return null;
    }
  }

  function setItem(key, value) {
    try {
      resolved.setItem(fullKey(key), String(value));
      return { ok: true };
    } catch {
      return { ok: false, code: 'STORAGE_ERROR', message: '本机存储写入失败（可能是存储空间不足或处于隐私模式）' };
    }
  }

  function removeItem(key) {
    try {
      resolved.removeItem(fullKey(key));
      return true;
    } catch {
      return false;
    }
  }

  function getJson(key, fallback = null) {
    const raw = getItem(key);
    if (raw === null || raw === '') return fallback;
    try {
      const parsed = JSON.parse(raw);
      if (parsed === null || parsed === undefined) return fallback;
      return parsed;
    } catch {
      return fallback;
    }
  }

  function setJson(key, value) {
    let text;
    try {
      text = JSON.stringify(value);
    } catch {
      return { ok: false, code: 'STORAGE_ERROR', message: '本机数据序列化失败' };
    }
    if (typeof text !== 'string') return { ok: false, code: 'STORAGE_ERROR', message: '本机数据序列化失败' };
    return setItem(key, text);
  }

  return {
    prefix: namespace,
    fullKey,
    getItem,
    setItem,
    removeItem,
    getJson,
    setJson,
  };
}
