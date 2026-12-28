// 浏览器端 API 适配器：统一请求 `/api/*`，把响应/异常规范化成 src/core/result.mjs 的 AppResult 信封。
// 约定：
//  - 绝不 console.log 请求 URL / 播放地址；错误文案通过 fail() 脱敏，不回显完整 URL 与查询串；
//  - 支持外部 AbortSignal（已中止立即返回 CANCELLED）与超时（TIMEOUT，默认 20s）；
//  - 网络失败映射为 NETWORK_ERROR；HTTP 非 2xx 且响应体不是合法信封时按状态码映射；
//  - 2xx 但响应体不是合法 JSON / 不是 `{ ok: boolean, ... }` 信封时映射为 UPSTREAM_ERROR。
import { ERROR_CODES, cancelled, fail, ok, toFailure } from '../../../../src/core/result.mjs';

export const DEFAULT_TIMEOUT_MS = 20000;

function normalizeBaseUrl(baseUrl) {
  if (typeof baseUrl !== 'string') return '';
  return baseUrl.trim().replace(/\/+$/, '');
}

/**
 * 拼接 API 地址：`/catalog/home` → `/api/catalog/home`；已带 `/api` 前缀的路径保持不变。
 * query 支持对象或 URLSearchParams/字符串；空值（null/undefined/''）会被跳过。
 */
export function buildApiUrl(baseUrl, path, query) {
  const base = normalizeBaseUrl(baseUrl);
  const rawPath = typeof path === 'string' && path.length > 0 ? path : '/';
  const withSlash = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  let apiPath;
  if (withSlash === '/api' || withSlash.startsWith('/api/') || withSlash.startsWith('/api?')) apiPath = withSlash;
  else apiPath = `/api${withSlash}`;

  let queryString = '';
  if (query instanceof URLSearchParams) {
    queryString = query.toString();
  } else if (typeof query === 'string') {
    queryString = query.replace(/^\?/, '');
  } else if (query && typeof query === 'object') {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') continue;
      params.set(key, String(value));
    }
    queryString = params.toString();
  }
  if (queryString) {
    const separator = apiPath.includes('?') ? '&' : '?';
    apiPath = `${apiPath}${separator}${queryString}`;
  }
  return `${base}${apiPath}`;
}

function mapHttpStatus(status, details) {
  const fallback = { source: 'web-api' };
  if (details !== undefined) fallback.details = details;
  return toFailure({ status }, fallback);
}

export function createApiClient({ baseUrl = '', fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const resolvedFetch = typeof fetchImpl === 'function' ? fetchImpl : typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;
  const defaultTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;

  async function request(method, path, { signal, query, body, timeoutMs: perCallTimeout } = {}) {
    if (signal && signal.aborted) return cancelled();

    let url;
    try {
      url = buildApiUrl(baseUrl, path, query);
    } catch {
      return fail(ERROR_CODES.VALIDATION_ERROR, '请求地址无效', { retryable: false });
    }

    if (!resolvedFetch) {
      return fail(ERROR_CODES.NETWORK_ERROR, '当前环境不支持网络请求', { retryable: false, source: 'web-api' });
    }

    const controller = new AbortController();
    let timedOut = false;
    let timer = null;
    const onExternalAbort = () => {
      try {
        controller.abort();
      } catch {
        /* 忽略：部分环境 AbortController 可能不可用 */
      }
    };
    if (signal) signal.addEventListener('abort', onExternalAbort, { once: true });

    let init;
    try {
      init = { method, signal: controller.signal, headers: { Accept: 'application/json' } };
      if (body !== undefined) {
        init.headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
    } catch {
      if (signal) signal.removeEventListener('abort', onExternalAbort);
      return fail(ERROR_CODES.VALIDATION_ERROR, '请求参数无法序列化', { retryable: false });
    }

    const limit = Number.isFinite(perCallTimeout) && perCallTimeout > 0 ? perCallTimeout : defaultTimeout;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        try {
          controller.abort();
        } catch {
          /* 忽略 */
        }
        const timeoutError = new Error('request timed out');
        timeoutError.name = 'TimeoutError';
        reject(timeoutError);
      }, limit);
    });

    let fetchPromise;
    try {
      fetchPromise = Promise.resolve(resolvedFetch(url, init));
    } catch (error) {
      fetchPromise = Promise.reject(error);
    }
    // 超时后 fetchPromise 仍可能 settle，提前挂一个空 catch 避免未处理拒绝。
    fetchPromise.catch(() => {});

    let response;
    try {
      response = await Promise.race([fetchPromise, timeoutPromise]);
    } catch (error) {
      if (timedOut) return fail(ERROR_CODES.TIMEOUT, '请求超时，请稍后重试', { source: 'web-api' });
      if (signal && signal.aborted) return cancelled();
      if (error && (error.name === 'AbortError' || error.code === 'ABORT_ERR' || error.code === 'ERR_CANCELED')) return cancelled();
      return fail(ERROR_CODES.NETWORK_ERROR, '无法连接服务端，请检查网络或确认网页服务已启动', { source: 'web-api' });
    } finally {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onExternalAbort);
    }

    if (!response || typeof response !== 'object') {
      return fail(ERROR_CODES.UPSTREAM_ERROR, '服务返回了无法识别的响应', { source: 'web-api' });
    }

    const status = Number.isInteger(response.status) ? response.status : 0;
    const httpOk = response.ok === false ? false : !(status >= 400);
    let parsed = null;
    let parseFailed = false;
    try {
      if (typeof response.json === 'function') parsed = await response.json();
      else if (typeof response.text === 'function') parsed = JSON.parse(await response.text());
      else parseFailed = true;
    } catch {
      parseFailed = true;
    }

    const isEnvelope = Boolean(parsed && typeof parsed === 'object' && typeof parsed.ok === 'boolean');

    if (isEnvelope) {
      if (parsed.ok === true) {
        if (!httpOk) return mapHttpStatus(status, status ? { status } : undefined);
        return ok(parsed.data === undefined ? null : parsed.data);
      }
      const error = parsed.error && typeof parsed.error === 'object' ? parsed.error : {};
      const code = typeof error.code === 'string' && error.code ? error.code : ERROR_CODES.INTERNAL;
      const message = typeof error.message === 'string' ? error.message : '';
      const options = { source: typeof error.source === 'string' && error.source ? error.source : 'web-api' };
      if (typeof error.retryable === 'boolean') options.retryable = error.retryable;
      if (error.details !== undefined) options.details = error.details;
      return fail(code, message, options);
    }

    if (!httpOk) {
      if (status) return mapHttpStatus(status, { status });
      return fail(ERROR_CODES.UPSTREAM_ERROR, '服务返回了异常响应', { source: 'web-api' });
    }
    if (parseFailed) return fail(ERROR_CODES.UPSTREAM_ERROR, '服务返回的数据无法解析', { source: 'web-api' });
    return fail(ERROR_CODES.UPSTREAM_ERROR, '服务返回了无法识别的响应格式', { source: 'web-api' });
  }

  function get(path, options = {}) {
    return request('GET', path, options);
  }

  return {
    baseUrl: normalizeBaseUrl(baseUrl),
    get,
    request,
  };
}
