// AppServices v1 实现：纯服务层（只依赖 src/core 与 src/platform/contracts，不访问任何平台实现或浏览器/Node 全局）。
// 契约见 .local/analysis/wave1/CONTRACTS.md §2 与 docs/cross-platform-architecture.md §2.3。
// 约定：
// - 所有方法返回 Promise<AppResult>，永不抛出；
// - payload 为命名对象（undefined/null 视为 {}，其它非对象值返回 VALIDATION_ERROR）；
// - context = { signal?, requestId? }：进入前已中止 -> CANCELLED；等待中中止 -> CANCELLED 并清理监听；
// - bridge.invoke 抛出/拒绝 -> toFailure（脱敏），bridge 直接返回值 -> ok(data)；
// - downloads.onProgress(handler) 经 bridge.subscribe('downloads.progress', ...) 订阅，返回幂等 unsubscribe；
// - sync.status 固定返回 available:false / P10_NOT_WIRED，不伪造成功。
import { ERROR_CODES, cancelled, fail, isFailure, ok, toFailure } from '../core/result.mjs';
import { CORE_PROTOCOL_VERSION, PRODUCT_VERSION, SYNC_PROTOCOL_VERSION } from '../core/version.mjs';
import {
  SERVICE_EVENT_NAMES,
  SERVICE_EVENTS,
  SERVICE_METHODS,
  SYNC_UNAVAILABLE_REASON,
  serviceEventNames,
  serviceMethodNames,
} from '../platform/contracts/services.mjs';

export { SERVICE_EVENT_NAMES, SERVICE_EVENTS, SERVICE_METHODS, serviceEventNames, serviceMethodNames };

const METHOD_SET = new Set(SERVICE_METHODS);
const DOWNLOADS_PROGRESS_EVENT = SERVICE_EVENT_NAMES.DOWNLOADS_PROGRESS;

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function clonePlain(value) {
  if (Array.isArray(value)) return value.map(clonePlain);
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value)) out[key] = clonePlain(value[key]);
    return out;
  }
  return value;
}

// 递归合并普通对象（数组/原始值整体替换；undefined 跳过），返回全新对象，不修改入参。
function mergePlain(base, patch) {
  const out = clonePlain(base);
  if (!isPlainObject(patch)) return out;
  for (const key of Object.keys(patch)) {
    const next = patch[key];
    if (next === undefined) continue;
    out[key] = isPlainObject(out[key]) && isPlainObject(next) ? mergePlain(out[key], next) : clonePlain(next);
  }
  return out;
}

function buildCapabilities({ bridge, platform, capabilities }) {
  const base = {
    platform,
    productVersion: PRODUCT_VERSION,
    coreProtocol: CORE_PROTOCOL_VERSION,
    sync: { available: false, protocol: SYNC_PROTOCOL_VERSION, reason: SYNC_UNAVAILABLE_REASON },
  };
  let merged = base;
  try {
    if (isPlainObject(bridge?.capabilities)) merged = mergePlain(merged, bridge.capabilities);
    if (isPlainObject(capabilities)) merged = mergePlain(merged, capabilities);
  } catch {
    merged = base;
  }
  merged.platform = platform;
  // 同步在 P10 接入前始终不可用：即使 bridge/调用方声明可用也不放行。
  merged.sync = {
    ...(isPlainObject(merged.sync) ? merged.sync : {}),
    available: false,
    protocol: SYNC_PROTOCOL_VERSION,
    reason: SYNC_UNAVAILABLE_REASON,
  };
  return merged;
}

function normalizeBridgeResult(value) {
  if (isFailure(value)) return toFailure(value);
  if (isPlainObject(value) && value.ok === true) return ok(Object.prototype.hasOwnProperty.call(value, 'data') ? value.data : null);
  if (isPlainObject(value) && value.ok === false) return toFailure(value);
  return ok(value);
}

function normalizePayload(payload) {
  if (payload === undefined || payload === null) return { ok: true, payload: {} };
  if (!isPlainObject(payload)) return { ok: false };
  return { ok: true, payload };
}

export function createAppServices(options = {}) {
  const config = isPlainObject(options) ? options : {};
  const bridge = config.bridge;
  const hasBridge = !!bridge && typeof bridge.invoke === 'function';
  const platform = typeof config.platform === 'string' && config.platform
    ? config.platform
    : (hasBridge && typeof bridge.platform === 'string' && bridge.platform ? bridge.platform : 'unknown');
  const capabilitySnapshot = buildCapabilities({
    bridge: hasBridge ? bridge : null,
    platform,
    capabilities: config.capabilities,
  });

  function failureFromError(error, method) {
    return toFailure(error, { details: { method }, source: platform });
  }

  // 通过桥调用；统一处理取消、参数校验、异常、信封归一化与监听清理。
  function callBridge(method, payload, context) {
    return new Promise(resolve => {
      const ctx = isPlainObject(context) ? context : {};
      const signal = ctx.signal && typeof ctx.signal === 'object' ? ctx.signal : undefined;
      const requestId = ctx.requestId;
      if (signal && signal.aborted === true) {
        resolve(cancelled());
        return;
      }
      const checked = normalizePayload(payload);
      if (!checked.ok) {
        resolve(fail(ERROR_CODES.VALIDATION_ERROR, '请求参数无效', { details: { method } }));
        return;
      }
      if (!hasBridge) {
        resolve(fail(ERROR_CODES.UNSUPPORTED, undefined, { details: { method, reason: 'BRIDGE_UNAVAILABLE' } }));
        return;
      }
      let settled = false;
      let onAbort = null;
      const finish = result => {
        if (settled) return;
        settled = true;
        if (signal && onAbort && typeof signal.removeEventListener === 'function') {
          try { signal.removeEventListener('abort', onAbort); } catch { /* 清理失败不影响结果 */ }
        }
        resolve(result);
      };
      if (signal && typeof signal.addEventListener === 'function') {
        onAbort = () => finish(cancelled());
        try {
          signal.addEventListener('abort', onAbort, { once: true });
        } catch {
          onAbort = null;
        }
      }
      let pending;
      try {
        pending = bridge.invoke(method, checked.payload, { signal, requestId });
      } catch (error) {
        finish(failureFromError(error, method));
        return;
      }
      Promise.resolve(pending).then(
        value => finish(normalizeBridgeResult(value)),
        error => finish(failureFromError(error, method))
      );
    });
  }

  // 本地计算的方法（sync.status / system.capabilities）：同样遵守取消与参数校验约定。
  function runLocal(method, payload, context, produce) {
    return new Promise(resolve => {
      const ctx = isPlainObject(context) ? context : {};
      if (ctx.signal && typeof ctx.signal === 'object' && ctx.signal.aborted === true) {
        resolve(cancelled());
        return;
      }
      const checked = normalizePayload(payload);
      if (!checked.ok) {
        resolve(fail(ERROR_CODES.VALIDATION_ERROR, '请求参数无效', { details: { method } }));
        return;
      }
      try {
        resolve(ok(produce(checked.payload)));
      } catch (error) {
        resolve(failureFromError(error, method));
      }
    });
  }

  function syncStatus(payload, context) {
    return runLocal('sync.status', payload, context, () => ({
      available: false,
      protocol: SYNC_PROTOCOL_VERSION,
      reason: SYNC_UNAVAILABLE_REASON,
    }));
  }

  function capabilitiesOf(payload, context) {
    return runLocal('system.capabilities', payload, context, () => clonePlain(capabilitySnapshot));
  }

  function subscribeEvent(event, handler) {
    const noop = () => {};
    if (typeof handler !== 'function') return noop;
    const subscribe = hasBridge && typeof bridge.subscribe === 'function' ? bridge.subscribe : null;
    if (!subscribe) return noop;
    let released = false;
    let innerUnsubscribe = null;
    // 事件处理器异常被捕获并忽略：不影响桥、其他订阅者或退订流程。
    const safeHandler = data => {
      if (released) return;
      try {
        handler(data);
      } catch { /* 安全策略：忽略订阅者自身异常 */ }
    };
    try {
      const result = subscribe.call(bridge, event, safeHandler);
      if (typeof result === 'function') innerUnsubscribe = result;
    } catch {
      return noop;
    }
    return function unsubscribe() {
      if (released) return;
      released = true;
      if (innerUnsubscribe) {
        try { innerUnsubscribe(); } catch { /* 退订异常不冒泡 */ }
      }
    };
  }

  const catalog = Object.freeze({
    home: (payload = {}, context) => callBridge('catalog.home', payload, context),
    browse: (payload = {}, context) => callBridge('catalog.browse', payload, context),
    series: (payload = {}, context) => callBridge('catalog.series', payload, context),
    episodes: (payload = {}, context) => callBridge('catalog.episodes', payload, context),
  });

  const search = Object.freeze({
    query: (payload = {}, context) => callBridge('search.query', payload, context),
  });

  const playback = Object.freeze({
    prepare: (payload = {}, context) => callBridge('playback.prepare', payload, context),
    saveProgress: (payload = {}, context) => callBridge('playback.saveProgress', payload, context),
    history: (payload = {}, context) => callBridge('playback.history', payload, context),
  });

  const downloads = Object.freeze({
    list: (payload = {}, context) => callBridge('downloads.list', payload, context),
    start: (payload = {}, context) => callBridge('downloads.start', payload, context),
    pause: (payload = {}, context) => callBridge('downloads.pause', payload, context),
    resume: (payload = {}, context) => callBridge('downloads.resume', payload, context),
    remove: (payload = {}, context) => callBridge('downloads.remove', payload, context),
    onProgress(handler) {
      return subscribeEvent(DOWNLOADS_PROGRESS_EVENT, handler);
    },
  });

  const library = Object.freeze({
    local: (payload = {}, context) => callBridge('library.local', payload, context),
    favorite: (payload = {}, context) => callBridge('library.favorite', payload, context),
    follow: (payload = {}, context) => callBridge('library.follow', payload, context),
    records: (payload = {}, context) => callBridge('library.records', payload, context),
  });

  const account = Object.freeze({
    status: (payload = {}, context) => callBridge('account.status', payload, context),
    logout: (payload = {}, context) => callBridge('account.logout', payload, context),
    officialRecords: (payload = {}, context) => callBridge('account.officialRecords', payload, context),
  });

  const settings = Object.freeze({
    get: (payload = {}, context) => callBridge('settings.get', payload, context),
    update: (payload = {}, context) => callBridge('settings.update', payload, context),
  });

  const update = Object.freeze({
    check: (payload = {}, context) => callBridge('update.check', payload, context),
    download: (payload = {}, context) => callBridge('update.download', payload, context),
    install: (payload = {}, context) => callBridge('update.install', payload, context),
  });

  const sync = Object.freeze({
    status: (payload = {}, context) => syncStatus(payload, context),
  });

  const diagnostics = Object.freeze({
    info: (payload = {}, context) => callBridge('diagnostics.info', payload, context),
    export: (payload = {}, context) => callBridge('diagnostics.export', payload, context),
  });

  const system = Object.freeze({
    capabilities: (payload = {}, context) => capabilitiesOf(payload, context),
    openExternal: (payload = {}, context) => callBridge('system.openExternal', payload, context),
    openFolder: (payload = {}, context) => callBridge('system.openFolder', payload, context),
  });

  // 通用入口：invoke('domain.method', payload, context)，与 bridge.invoke 同形，便于测试与运行时路由。
  function invoke(method, payload = {}, context) {
    if (typeof method !== 'string' || !METHOD_SET.has(method)) {
      return Promise.resolve(fail(ERROR_CODES.UNSUPPORTED, undefined, {
        details: { method: typeof method === 'string' ? method : String(method), reason: 'UNKNOWN_METHOD' },
      }));
    }
    if (method === 'sync.status') return syncStatus(payload, context);
    if (method === 'system.capabilities') return capabilitiesOf(payload, context);
    return callBridge(method, payload, context);
  }

  return Object.freeze({
    platform,
    catalog,
    search,
    playback,
    downloads,
    library,
    account,
    settings,
    update,
    sync,
    diagnostics,
    system,
    invoke,
  });
}
