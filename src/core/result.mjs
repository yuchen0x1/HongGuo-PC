// 共享结果信封与错误码（纯 ESM；不依赖 Node、浏览器或 Electron）。
// 目标契约见 docs/cross-platform-architecture.md 2.3。新增字段必须保持向后兼容。

export const ERROR_CODES = Object.freeze({
  CANCELLED: 'CANCELLED',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  NETWORK_ERROR: 'NETWORK_ERROR',
  TIMEOUT: 'TIMEOUT',
  UPSTREAM_ERROR: 'UPSTREAM_ERROR',
  AUTH_REQUIRED: 'AUTH_REQUIRED',
  PERMISSION_DENIED: 'PERMISSION_DENIED',
  RATE_LIMITED: 'RATE_LIMITED',
  UNSUPPORTED: 'UNSUPPORTED',
  CAPABILITY_UNAVAILABLE: 'CAPABILITY_UNAVAILABLE',
  QUALITY_UNAVAILABLE: 'QUALITY_UNAVAILABLE',
  STORAGE_ERROR: 'STORAGE_ERROR',
  SECURE_STORE_UNAVAILABLE: 'SECURE_STORE_UNAVAILABLE',
  PROTOCOL_INCOMPATIBLE: 'PROTOCOL_INCOMPATIBLE',
  NOT_IMPLEMENTED: 'NOT_IMPLEMENTED',
  CURSOR_EXPIRED: 'CURSOR_EXPIRED',
  INTERNAL: 'INTERNAL',
});

const CODE_SET = new Set(Object.values(ERROR_CODES));
const RETRYABLE_CODES = new Set([
  ERROR_CODES.NETWORK_ERROR,
  ERROR_CODES.TIMEOUT,
  ERROR_CODES.RATE_LIMITED,
  ERROR_CODES.UPSTREAM_ERROR,
]);

const DEFAULT_MESSAGES = Object.freeze({
  CANCELLED: '操作已取消',
  VALIDATION_ERROR: '请求参数无效',
  NOT_FOUND: '请求的内容不存在',
  CONFLICT: '数据存在冲突',
  NETWORK_ERROR: '网络连接失败，请检查网络后重试',
  TIMEOUT: '操作超时，请稍后重试',
  UPSTREAM_ERROR: '上游服务暂时不可用',
  AUTH_REQUIRED: '需要登录后继续',
  PERMISSION_DENIED: '没有执行该操作的权限',
  RATE_LIMITED: '请求过于频繁，请稍后重试',
  UNSUPPORTED: '当前平台不支持该功能',
  CAPABILITY_UNAVAILABLE: '当前设备不提供该能力',
  QUALITY_UNAVAILABLE: '所选清晰度暂不可用',
  STORAGE_ERROR: '本地存储读写失败',
  SECURE_STORE_UNAVAILABLE: '系统安全存储不可用',
  PROTOCOL_INCOMPATIBLE: '协议版本不兼容',
  NOT_IMPLEMENTED: '功能尚未实现',
  CURSOR_EXPIRED: '同步游标已过期，需要重新获取快照',
  INTERNAL: '操作失败，请稍后重试',
});

const LINK_PATTERN = /https?:\/\/[^\s"'<>]+/gi;

function cleanText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(LINK_PATTERN, '[链接已隐藏]').replace(/\s+/g, ' ').trim().slice(0, 240);
}

function statusOf(error) {
  const candidates = [error?.status, error?.statusCode, error?.response?.status];
  for (const candidate of candidates) {
    if (Number.isInteger(candidate) && candidate >= 100 && candidate <= 599) return candidate;
  }
  return 0;
}

function mapStatus(status) {
  if (status === 400 || status === 422) return ERROR_CODES.VALIDATION_ERROR;
  if (status === 401) return ERROR_CODES.AUTH_REQUIRED;
  if (status === 403) return ERROR_CODES.PERMISSION_DENIED;
  if (status === 404) return ERROR_CODES.NOT_FOUND;
  if (status === 409) return ERROR_CODES.CONFLICT;
  if (status === 429) return ERROR_CODES.RATE_LIMITED;
  if (status >= 500) return ERROR_CODES.UPSTREAM_ERROR;
  return '';
}

export function ok(data) {
  return { ok: true, data: data === undefined ? null : data };
}

export function fail(code, message, options = {}) {
  const normalizedCode = CODE_SET.has(code) ? code : ERROR_CODES.INTERNAL;
  const retryable = typeof options.retryable === 'boolean' ? options.retryable : RETRYABLE_CODES.has(normalizedCode);
  const error = {
    code: normalizedCode,
    message: cleanText(message) || DEFAULT_MESSAGES[normalizedCode],
    retryable,
  };
  if (options.details !== undefined) error.details = options.details;
  if (options.source !== undefined) error.source = options.source;
  return { ok: false, error };
}

export function cancelled(message) {
  return fail(ERROR_CODES.CANCELLED, message || DEFAULT_MESSAGES.CANCELLED, { retryable: false });
}

export function isOk(result) {
  return Boolean(result && result.ok === true);
}

export function isFailure(result) {
  return Boolean(result && result.ok === false && result.error && typeof result.error.code === 'string');
}

// 将任意抛出值/异常规范化成统一失败信封；不会透传堆栈或带签名查询串的完整 URL。
export function toFailure(error, fallback = {}) {
  if (isFailure(error) && error.ok === false) {
    return fail(error.error.code, error.error.message, {
      retryable: error.error.retryable,
      details: error.error.details,
      source: error.error.source,
    });
  }
  const name = typeof error?.name === 'string' ? error.name : '';
  const rawCode = typeof error?.code === 'string' ? error.code : '';
  const status = statusOf(error);
  let code = '';
  if (rawCode === 'ERR_CANCELED' || rawCode === 'ABORT_ERR' || rawCode === 'CANCELLED' || name === 'AbortError') {
    code = ERROR_CODES.CANCELLED;
  } else if (name === 'TimeoutError' || rawCode === 'ETIMEDOUT' || rawCode === 'ESOCKETTIMEDOUT' || status === 408 || status === 504) {
    code = ERROR_CODES.TIMEOUT;
  } else if (/^(ECONN|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ERR_NETWORK|EPIPE|ECONNRESET)/.test(rawCode)) {
    code = ERROR_CODES.NETWORK_ERROR;
  } else if (CODE_SET.has(rawCode) && rawCode !== ERROR_CODES.INTERNAL) {
    code = rawCode;
  } else if (CODE_SET.has(fallback.code) && fallback.code !== ERROR_CODES.INTERNAL) {
    code = fallback.code;
  } else if (status) {
    code = mapStatus(status) || ERROR_CODES.INTERNAL;
  } else if (rawCode === ERROR_CODES.INTERNAL) {
    code = ERROR_CODES.INTERNAL;
  } else {
    code = ERROR_CODES.INTERNAL;
  }
  const message = cleanText(fallback.message) || cleanText(typeof error === 'string' ? error : error?.message) || DEFAULT_MESSAGES[code];
  const options = { retryable: fallback.retryable };
  if (fallback.details !== undefined) options.details = fallback.details;
  if (fallback.source !== undefined) options.source = fallback.source;
  return fail(code, message, options);
}
