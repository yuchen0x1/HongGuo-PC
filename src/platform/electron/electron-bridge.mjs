// Electron 适配器：把 preload.js 暴露的 electronAPI 调用/事件/旧返回形状映射为 AppServices v1 的桥接口。
// 桥形状：{ platform, capabilities, invoke(method, payload, { signal, requestId }), subscribe(event, handler) }。
// 约束：invoke 永不抛出；旧形状 { success, ... } / 异常 / 直接返回值统一归一化为 AppResult 信封；
// 错误文案脱敏（隐藏 URL、去掉堆栈行与 Electron IPC 包装前缀），不透传 IPC 通道名。
// 取消：electronAPI 没有取消通道，signal 中止时桥返回 CANCELLED；已经发给主进程的副作用不会撤销。
import { ERROR_CODES, cancelled, fail, isFailure, ok, toFailure } from '../../core/result.mjs';
import { SYNC_PROTOCOL_VERSION } from '../../core/version.mjs';
import { SYNC_UNAVAILABLE_REASON } from '../contracts/services.mjs';
import { ELECTRON_EVENT_SOURCES, ELECTRON_SERVICE_ALTERNATES, ELECTRON_SERVICE_MAPPING } from './mapping.mjs';

const SOURCE = 'electron';
const CODE_VALUES = new Set(Object.values(ERROR_CODES));

// 现有主进程返回的稳定中文文案 -> 错误码（精确匹配优先）。
const LEGACY_ERROR_TABLE = Object.freeze({
  '任务不存在': ERROR_CODES.NOT_FOUND,
  '任务仍在进行中或已完成': ERROR_CODES.CONFLICT,
  '更新已取消。': ERROR_CODES.CANCELLED,
  '正在安装更新，无法取消。': ERROR_CODES.CONFLICT,
  '请先完成更新下载。': ERROR_CODES.CONFLICT,
  '更新信息已失效，请重新检查更新。': ERROR_CODES.CONFLICT,
  '无法准备应用内更新，请重试或前往发布页下载安装。': ERROR_CODES.INTERNAL,
  '缺少链接': ERROR_CODES.VALIDATION_ERROR,
  '仅支持打开网页链接': ERROR_CODES.VALIDATION_ERROR,
  '不支持的语言设置': ERROR_CODES.VALIDATION_ERROR,
  '不支持的画中画小窗模式': ERROR_CODES.VALIDATION_ERROR,
  '没有要删除的任务': ERROR_CODES.VALIDATION_ERROR,
});

// 关键词映射（按顺序匹配；先判断“无法取消”等例外，再判断通用词）。
const LEGACY_ERROR_RULES = Object.freeze([
  [/无法取消|不能取消/, ERROR_CODES.CONFLICT],
  [/取消/, ERROR_CODES.CANCELLED],
  [/不存在|找不到|未找到/, ERROR_CODES.NOT_FOUND],
  [/进行中|已完成|已存在|冲突|失效|占用/, ERROR_CODES.CONFLICT],
  [/未登录|需要登录|登录已失效|请重新登录|登录态/, ERROR_CODES.AUTH_REQUIRED],
  [/权限|无权|禁止访问|拒绝访问/, ERROR_CODES.PERMISSION_DENIED],
  [/过于频繁|限流/, ERROR_CODES.RATE_LIMITED],
  [/超时|timeout/i, ERROR_CODES.TIMEOUT],
  [/代理|网络|连接失败|无法连接|上游|请求失败|ENOTFOUND|ECONN|ETIMEDOUT/i, ERROR_CODES.NETWORK_ERROR],
  [/不支持|已关闭|已移除|不可用|暂不可用|未提供/, ERROR_CODES.UNSUPPORTED],
  [/存储|磁盘|空间不足|写入失败/, ERROR_CODES.STORAGE_ERROR],
  [/参数|无效|缺少|格式|校验/, ERROR_CODES.VALIDATION_ERROR],
]);

function hasOwn(target, key) {
  return target !== null && target !== undefined && Object.prototype.hasOwnProperty.call(target, key);
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function pick(source, keys) {
  for (const key of keys) {
    if (hasOwn(source, key) && source[key] !== undefined && source[key] !== null && source[key] !== '') return source[key];
  }
  return undefined;
}

function omit(source, keys) {
  const excluded = new Set(keys);
  const out = {};
  for (const key of Object.keys(source)) if (!excluded.has(key)) out[key] = source[key];
  return out;
}

// 取干净的一行文案：去堆栈行、去 "Error:" 前缀；URL 由 result.fail 的 cleanText 再隐藏。
export function sanitizeLegacyMessage(raw) {
  if (typeof raw !== 'string') return '';
  const firstLine = raw.split(/\r?\n/).find(line => line.trim()) || '';
  return firstLine
    .replace(/\s+at\s+\S.*$/, '')
    .replace(/^\s*(?:[A-Za-z]*Error:\s*)+/, '')
    .trim();
}

export function sanitizeThrownMessage(raw) {
  if (typeof raw !== 'string') return '';
  const unwrapped = raw
    .replace(/^\s*Error invoking remote method '[^']*':\s*/, '')
    .replace(/^\s*(?:[A-Za-z]*Error:\s*)+/, '');
  return sanitizeLegacyMessage(unwrapped);
}

// 把任意抛出值整理成只含安全字段的对象（保留 name/code/status 供 toFailure 分类，不带 stack）。
export function describeThrownError(error) {
  if (error && typeof error === 'object') {
    const described = {};
    if (typeof error.name === 'string' && error.name) described.name = error.name;
    if (typeof error.code === 'string' && error.code) described.code = error.code;
    if (typeof error.message === 'string') described.message = sanitizeThrownMessage(error.message);
    for (const key of ['status', 'statusCode']) {
      if (typeof error[key] === 'number') described[key] = error[key];
    }
    if (error.response && typeof error.response === 'object' && typeof error.response.status === 'number') {
      described.response = { status: error.response.status };
    }
    return described;
  }
  if (typeof error === 'string') return { message: sanitizeThrownMessage(error) };
  return {};
}

export function mapLegacyErrorCode(message, explicitCode) {
  if (typeof explicitCode === 'string') {
    const upper = explicitCode.trim().toUpperCase();
    if (CODE_VALUES.has(upper)) return upper;
  }
  const text = sanitizeLegacyMessage(typeof message === 'string' ? message : '');
  if (!text) return ERROR_CODES.INTERNAL;
  if (hasOwn(LEGACY_ERROR_TABLE, text)) return LEGACY_ERROR_TABLE[text];
  for (const [pattern, code] of LEGACY_ERROR_RULES) {
    if (pattern.test(text)) return code;
  }
  return ERROR_CODES.INTERNAL;
}

function legacyFailure(value, method) {
  const errorField = value.error;
  if (value.cancelled === true || (isPlainObject(errorField) && errorField.cancelled === true)) {
    return method
      ? fail(ERROR_CODES.CANCELLED, undefined, { retryable: false, details: { method } })
      : cancelled();
  }
  const explicitCode = [
    value.code,
    value.errorCode,
    isPlainObject(errorField) ? errorField.code : undefined,
  ].find(code => typeof code === 'string' && CODE_VALUES.has(code.trim().toUpperCase()));
  const rawMessage = typeof errorField === 'string'
    ? errorField
    : (isPlainObject(errorField) && typeof errorField.message === 'string'
      ? errorField.message
      : (typeof value.message === 'string' ? value.message : ''));
  const message = sanitizeLegacyMessage(rawMessage);
  const code = mapLegacyErrorCode(message, explicitCode);
  return fail(code, message || undefined, method ? { details: { method } } : {});
}

// 归一化 electronAPI 返回值：
// - AppResult 信封（ok:true / ok:false+error.code）保持信封并脱敏；
// - { success:false, ... } / { success:false, error } / { error:string } 旧失败形状 -> 失败信封（cancelled:true -> CANCELLED）；
// - { success:true, data } -> ok(data)；{ success:true, results/report/... } -> ok(去掉 success 后的对象)；{ success:true } -> ok({})；
// - 其它直接返回值（数组、对象、null、字符串…）-> ok(value)。
export function normalizeElectronResult(value, options = {}) {
  const method = isPlainObject(options) && typeof options.method === 'string' ? options.method : '';
  if (isFailure(value)) return toFailure(value);
  if (isPlainObject(value)) {
    if (value.ok === true && !hasOwn(value, 'success')) {
      return ok(hasOwn(value, 'data') ? value.data : null);
    }
    if (value.success === false || value.ok === false) return legacyFailure(value, method);
    if (value.success === true) {
      const rest = {};
      for (const key of Object.keys(value)) if (key !== 'success') rest[key] = value[key];
      if (hasOwn(rest, 'data')) return ok(rest.data);
      return ok(rest);
    }
    if (typeof value.error === 'string' && value.error.trim()) return legacyFailure(value, method);
  }
  return ok(value);
}

class ArgumentError extends Error {
  constructor(field, message) {
    super(message);
    this.name = 'ArgumentError';
    this.field = field;
  }
}

function requireId(value, field) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.trim()) return value.trim();
  throw new ArgumentError(field, `缺少必要参数 ${field}`);
}

function optionalText(value) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function requireNumber(value, field) {
  const number = typeof value === 'number' ? value : (typeof value === 'string' && value.trim() ? Number(value) : NaN);
  if (!Number.isFinite(number)) throw new ArgumentError(field, `参数 ${field} 必须是有效数字`);
  return number;
}

function requireIndex(value, field) {
  const number = requireNumber(value, field);
  if (number < 0) throw new ArgumentError(field, `参数 ${field} 必须是非负整数`);
  return Math.trunc(number);
}

function optionalOptions(source, excludedKeys) {
  if (hasOwn(source, 'options') && source.options !== undefined) return source.options;
  const rest = omit(source, excludedKeys);
  return Object.keys(rest).length ? rest : undefined;
}

// 每个服务方法 -> electronAPI 实参列表（必要时返回备用 electronAPI 方法名）。
// 参数缺失/非法时抛 ArgumentError，由 invoke 转为 VALIDATION_ERROR 信封，不调用 electronAPI。
const ARG_BUILDERS = Object.freeze({
  'catalog.home': p => ({ args: [p] }),
  'catalog.browse': p => ({ args: [p] }),
  'catalog.series': p => ({
    args: [requireId(pick(p, ['seriesId', 'series_id', 'id']), 'seriesId'), optionalText(pick(p, ['vid', 'videoId']))],
  }),
  'catalog.episodes': p => ({
    args: [requireId(pick(p, ['seriesId', 'series_id', 'id']), 'seriesId'), optionalOptions(p, ['seriesId', 'series_id', 'id'])],
  }),
  'search.query': p => ({
    args: [requireId(pick(p, ['keyword', 'query', 'q', 'text']), 'keyword'), optionalOptions(p, ['keyword', 'query', 'q', 'text'])],
  }),
  'playback.prepare': p => ({ args: [p] }),
  'playback.saveProgress': p => {
    const args = [
      requireId(pick(p, ['seriesId', 'series_id', 'id']), 'seriesId'),
      requireIndex(pick(p, ['vidIndex', 'vid_index', 'index', 'episodeIndex']), 'vidIndex'),
      Math.max(0, requireNumber(pick(p, ['currentTime', 'positionSec', 'seconds', 'position']), 'currentTime')),
    ];
    if (hasOwn(p, 'metadata') && p.metadata !== undefined) args.push(p.metadata);
    return { args };
  },
  'playback.history': () => ({ args: [] }),
  'downloads.list': () => ({ args: [] }),
  'downloads.start': p => {
    const args = [
      requireId(pick(p, ['seriesId', 'series_id', 'id']), 'seriesId'),
      requireIndex(pick(p, ['vidIndex', 'vid_index', 'index', 'episodeIndex']), 'vidIndex'),
    ];
    const quality = optionalText(p.quality);
    if (quality !== undefined) args.push(quality);
    return { args };
  },
  'downloads.pause': p => ({ args: [requireId(pick(p, ['taskId', 'id']), 'taskId')] }),
  'downloads.resume': p => ({ args: [requireId(pick(p, ['taskId', 'id']), 'taskId')] }),
  'downloads.remove': p => ({ args: [requireId(pick(p, ['taskId', 'id']), 'taskId')] }),
  'library.local': p => ({ args: [optionalOptions(p, [])] }),
  'library.records': () => ({ args: [] }),
  'account.status': () => ({ args: [] }),
  'account.logout': () => ({ args: [] }),
  'account.officialRecords': p => ({ args: [optionalOptions(p, [])] }),
  'settings.get': () => ({ args: [] }),
  'settings.update': p => {
    if (hasOwn(p, 'settings') && isPlainObject(p.settings)) return { args: [p.settings] };
    if (hasOwn(p, 'patch') && isPlainObject(p.patch)) return { args: [p.patch] };
    return { args: [p] };
  },
  'update.check': () => ({ args: [] }),
  'update.download': () => ({ args: [] }),
  'update.install': () => ({ args: [] }),
  'diagnostics.info': () => ({ args: [] }),
  'diagnostics.export': () => ({ args: [] }),
  'system.openExternal': p => {
    const url = requireId(pick(p, ['url', 'href']), 'url');
    if (!/^https?:\/\//i.test(url)) throw new ArgumentError('url', '仅支持打开 http/https 链接');
    return { args: [url] };
  },
  'system.openFolder': p => {
    const taskId = pick(p, ['taskId', 'id']);
    if (taskId !== undefined) return { args: [requireId(taskId, 'taskId')] };
    const filePath = typeof p.path === 'string' ? p.path.trim() : (typeof p.filePath === 'string' ? p.filePath.trim() : '');
    if (filePath) return { electronMethod: 'showInFolder', args: [filePath] };
    throw new ArgumentError('taskId', '需要 taskId 或 path');
  },
});

function buildCall(method, payload) {
  let electronMethod = ELECTRON_SERVICE_MAPPING[method];
  const builder = ARG_BUILDERS[method];
  if (!builder) {
    return { electronMethod, args: payload === undefined ? [] : [payload] };
  }
  const input = payload === undefined || payload === null ? {} : payload;
  if (!isPlainObject(input)) throw new ArgumentError('payload', '请求参数必须是对象');
  const built = builder(input) || {};
  if (built.electronMethod && built.electronMethod !== electronMethod) {
    const alternates = ELECTRON_SERVICE_ALTERNATES[method] || [];
    if (!alternates.includes(built.electronMethod)) throw new ArgumentError('method', '无效的备用桥接方法');
    electronMethod = built.electronMethod;
  }
  return { electronMethod, args: Array.isArray(built.args) ? built.args : [] };
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

// 能力快照只表示“当前 electronAPI 是否提供对应映射”（bridge 层可用性），不代表平台策略已支持；
// 例如 update.* 仍由主进程判断平台（Windows x64 之外会返回失败）。
function buildElectronCapabilities(api, platform) {
  const has = name => !!api && typeof api[name] === 'function';
  const mapped = method => {
    const name = ELECTRON_SERVICE_MAPPING[method];
    return typeof name === 'string' && has(name);
  };
  return deepFreeze({
    platform,
    runtime: 'electron',
    catalog: {
      home: mapped('catalog.home'),
      browse: mapped('catalog.browse'),
      series: mapped('catalog.series'),
      episodes: mapped('catalog.episodes'),
    },
    search: { query: mapped('search.query') },
    playback: {
      prepare: mapped('playback.prepare'),
      saveProgress: mapped('playback.saveProgress'),
      history: mapped('playback.history'),
      compatTranscode: has('transcodeForPlayback'),
      diagnostics: has('getPlaybackDiagnostics'),
      casting: has('discoverCastDevices') && has('startCasting'),
    },
    downloads: {
      list: mapped('downloads.list'),
      start: mapped('downloads.start'),
      pause: mapped('downloads.pause'),
      resume: mapped('downloads.resume'),
      remove: mapped('downloads.remove'),
      progressEvents: has(ELECTRON_EVENT_SOURCES['downloads.progress']),
      background: has('getDownloadTasks') && has('downloadSingleEpisode'),
    },
    library: {
      local: mapped('library.local'),
      favorite: false,
      follow: false,
      records: mapped('library.records'),
    },
    account: {
      status: mapped('account.status'),
      logout: mapped('account.logout'),
      officialRecords: mapped('account.officialRecords'),
    },
    settings: { get: mapped('settings.get'), update: mapped('settings.update') },
    update: { check: mapped('update.check'), download: mapped('update.download'), install: mapped('update.install') },
    sync: { available: false, protocol: SYNC_PROTOCOL_VERSION, reason: SYNC_UNAVAILABLE_REASON },
    diagnostics: { info: mapped('diagnostics.info'), export: mapped('diagnostics.export') },
    system: {
      capabilities: true,
      openExternal: mapped('system.openExternal'),
      openFolder: has('openFolder') || has('showInFolder'),
    },
    systemMediaControls: { available: false, reason: 'NOT_IMPLEMENTED' },
    casting: { available: has('discoverCastDevices') && has('startCasting') },
  });
}

function raceWithSignal(promise, signal) {
  if (!signal || typeof signal !== 'object' || typeof signal.addEventListener !== 'function') return promise;
  if (signal.aborted === true) return Promise.resolve(cancelled());
  return new Promise(resolve => {
    let settled = false;
    let onAbort = null;
    const finish = value => {
      if (settled) return;
      settled = true;
      if (onAbort && typeof signal.removeEventListener === 'function') {
        try { signal.removeEventListener('abort', onAbort); } catch { /* 清理失败不影响结果 */ }
      }
      resolve(value);
    };
    onAbort = () => finish(cancelled());
    try {
      signal.addEventListener('abort', onAbort, { once: true });
    } catch {
      onAbort = null;
    }
    promise.then(finish, error => finish(toFailure(describeThrownError(error), { source: SOURCE })));
  });
}

export function createElectronBridge(electronAPI, options = {}) {
  const settings = isPlainObject(options) ? options : {};
  const platform = typeof settings.platform === 'string' && settings.platform ? settings.platform : 'electron';
  const api = electronAPI && (typeof electronAPI === 'object' || typeof electronAPI === 'function') ? electronAPI : null;
  const onHandlerError = typeof settings.onHandlerError === 'function' ? settings.onHandlerError : null;
  const capabilities = buildElectronCapabilities(api, platform);

  // onHandlerError 只收到脱敏后的 AppError 形状（无堆栈、URL 已隐藏），观察回调自身异常同样不外溢。
  function notifyHandlerError(error) {
    if (!onHandlerError) return;
    try { onHandlerError(toFailure(describeThrownError(error), { source: SOURCE }).error); } catch { /* ignore */ }
  }

  async function invoke(method, payload, context = {}) {
    const ctx = isPlainObject(context) ? context : {};
    const signal = ctx.signal;
    const methodName = typeof method === 'string' ? method : String(method);
    try {
      if (signal && signal.aborted === true) return cancelled();
      if (typeof method !== 'string' || !hasOwn(ELECTRON_SERVICE_MAPPING, method)) {
        return fail(ERROR_CODES.UNSUPPORTED, undefined, { details: { method: methodName, reason: 'UNKNOWN_METHOD' } });
      }
      const mapped = ELECTRON_SERVICE_MAPPING[method];
      if (!mapped) {
        return fail(ERROR_CODES.UNSUPPORTED, undefined, { details: { method, reason: 'NO_ELECTRON_MAPPING' } });
      }
      let call;
      try {
        call = buildCall(method, payload);
      } catch (error) {
        if (error instanceof ArgumentError) {
          return fail(ERROR_CODES.VALIDATION_ERROR, error.message, { details: { method, field: error.field } });
        }
        return toFailure(describeThrownError(error), { details: { method }, source: SOURCE });
      }
      const electronMethod = call.electronMethod;
      const fn = api ? api[electronMethod] : undefined;
      if (typeof fn !== 'function') {
        return fail(ERROR_CODES.UNSUPPORTED, undefined, {
          details: { method, electronMethod, reason: 'ELECTRON_METHOD_MISSING' },
        });
      }
      if (signal && signal.aborted === true) return cancelled();
      // electronAPI 无取消通道：中止时桥直接返回 CANCELLED；已在途的调用结果被忽略（副作用不撤销）。
      const pending = Promise.resolve()
        .then(() => fn.apply(api, call.args))
        .then(
          value => normalizeElectronResult(value, { method }),
          error => toFailure(describeThrownError(error), { details: { method, electronMethod }, source: SOURCE })
        );
      return await raceWithSignal(pending, signal);
    } catch (error) {
      // 防御性兜底：invoke 绝不向调用方抛出。
      return toFailure(describeThrownError(error), { details: { method: methodName }, source: SOURCE });
    }
  }

  function subscribe(event, handler) {
    const noop = () => {};
    if (typeof event !== 'string' || typeof handler !== 'function') return noop;
    if (!hasOwn(ELECTRON_EVENT_SOURCES, event)) return noop;
    const sourceName = ELECTRON_EVENT_SOURCES[event];
    const subscribeFn = api ? api[sourceName] : undefined;
    if (typeof subscribeFn !== 'function') return noop;
    let released = false;
    let innerUnsubscribe = null;
    // 事件处理器异常策略：捕获并忽略（不冒泡到 IPC 回调，不自动退订），可通过 options.onHandlerError 观察。
    const safeHandler = data => {
      if (released) return;
      try {
        handler(data);
      } catch (error) {
        notifyHandlerError(error);
      }
    };
    try {
      const result = subscribeFn.call(api, safeHandler);
      innerUnsubscribe = typeof result === 'function' ? result : null;
    } catch (error) {
      notifyHandlerError(error);
      return noop;
    }
    return function unsubscribe() {
      if (released) return;
      released = true;
      if (innerUnsubscribe) {
        try { innerUnsubscribe(); } catch (error) { notifyHandlerError(error); }
      }
    };
  }

  return Object.freeze({
    platform,
    capabilities,
    mapping: ELECTRON_SERVICE_MAPPING,
    eventSources: ELECTRON_EVENT_SOURCES,
    hasElectronMethod(name) {
      return typeof name === 'string' && !!api && typeof api[name] === 'function';
    },
    invoke,
    subscribe,
  });
}
