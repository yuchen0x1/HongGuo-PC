// 共享核心：日志与诊断脱敏规则（docs/cross-platform-architecture.md §2.2 数据边界、§3.2 错误与日志）。
// 纯 ESM；不读取系统时间，不依赖平台。平台只负责输出去向，脱敏规则统一在此。

/** 需整体脱敏的字段名（大小写、连字符、下划线无关，匹配时会归一化）。 */
export const REDACTED_KEYS = Object.freeze([
  'cookie',
  'cookies',
  'set-cookie',
  'authorization',
  'proxy-authorization',
  'auth',
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'device_token',
  'password',
  'passwd',
  'pwd',
  'proxyPassword',
  'proxy_password',
  'secret',
  'client_secret',
  'setupKey',
  'setup_key',
  'x-hongguo-setup-key',
  'apiKey',
  'api_key',
  'session',
  'sessionId',
  'session_id',
  'csrf',
  'xsrf',
  'privateKey',
  'private_key',
  'credential',
  'credentials',
  'signature',
]);

/** 脱敏占位文本。 */
export const REDACTED_TEXT = '[REDACTED]';

const REDACTED_KEY_SET = new Set(REDACTED_KEYS.map(key => key.toLowerCase().replace(/[^a-z0-9]/g, '')));
const SENSITIVE_SUFFIX = /(?:password|passwd|secret|cookie|token|authorization|apikey|setupkey|privatekey|credential|signature|authkey)$/;
const SPECIAL_SENSITIVE_KEYS = new Set(['auth', 'pwd', 'sig', 'sign', 'sid', 'csrf', 'xsrf', 'session', 'setcookie']);
// URL 查询串/片段中即使不含敏感词也应遮蔽值的参数（签名、过期时间、策略等）。
const QUERY_SENSITIVE_KEYS = new Set(['expires', 'expire', 'policy', 'keypairid', 'xamzexpires', 'xamzsignature', 'xgoogexpires', 'xgoogsignature']);

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function normalizeKeyName(key) {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** 判断字段名是否属于敏感键（cookie / authorization / token / password / proxyPassword / secret / setupKey 等）。 */
export function isSensitiveKey(key) {
  if (typeof key !== 'string') return false;
  const normalized = normalizeKeyName(key);
  if (!normalized) return false;
  if (REDACTED_KEY_SET.has(normalized)) return true;
  if (SPECIAL_SENSITIVE_KEYS.has(normalized)) return true;
  return SENSITIVE_SUFFIX.test(normalized);
}

function safeDecode(text) {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    return text;
  }
}

function sanitizeQueryString(query) {
  if (!query) return '';
  const parts = [];
  for (const rawPart of query.split('&')) {
    if (!rawPart) continue;
    const equals = rawPart.indexOf('=');
    const rawKey = equals >= 0 ? rawPart.slice(0, equals) : rawPart;
    const decodedKey = safeDecode(rawKey);
    if (isSensitiveKey(decodedKey) || QUERY_SENSITIVE_KEYS.has(normalizeKeyName(decodedKey))) {
      parts.push(`${rawKey}=${REDACTED_TEXT}`);
    } else {
      parts.push(rawPart);
    }
  }
  return parts.join('&');
}

/**
 * 清洗 URL：去掉 userinfo（user:pass@）、整段移除 fragment（#…，避免泄漏 OAuth 片段令牌）、
 * 将查询串中的敏感参数值替换为 [REDACTED]（保留非敏感参数），并限制长度。
 * 非字符串返回空串；不抛异常。
 */
export function sanitizeUrl(input, options = {}) {
  if (typeof input !== 'string') return '';
  const source = options !== null && typeof options === 'object' ? options : {};
  const maxLength = Math.max(32, Math.min(8192, Number.isFinite(source.maxLength) ? Math.floor(source.maxLength) : 2048));
  let text = input.trim();
  if (!text) return '';
  if (text.length > 16384) text = text.slice(0, 16384);
  const hashIndex = text.indexOf('#');
  if (hashIndex >= 0) text = text.slice(0, hashIndex);
  const queryIndex = text.indexOf('?');
  let base = text;
  let query = '';
  if (queryIndex >= 0) {
    base = text.slice(0, queryIndex);
    query = text.slice(queryIndex + 1);
  }
  let schemePrefix = '';
  let rest = base;
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*:)?\/\//.exec(base);
  if (schemeMatch) {
    schemePrefix = schemeMatch[0];
    rest = base.slice(schemePrefix.length);
  }
  const slashIndex = rest.indexOf('/');
  let authority = slashIndex >= 0 ? rest.slice(0, slashIndex) : rest;
  const path = slashIndex >= 0 ? rest.slice(slashIndex) : '';
  const atIndex = authority.lastIndexOf('@');
  if (atIndex >= 0) authority = authority.slice(atIndex + 1);
  let output = `${schemePrefix}${authority}${path}`;
  const safeQuery = sanitizeQueryString(query);
  if (safeQuery) output += `?${safeQuery}`;
  if (output.length > maxLength) output = `${output.slice(0, Math.max(0, maxLength - 1))}…`;
  return output;
}

function sanitizeString(input, maxStringLength) {
  const limit = maxStringLength;
  let output = input.length > limit * 4 ? input.slice(0, limit * 4) : input;
  output = output.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, (_match, scheme) => `${scheme} ${REDACTED_TEXT}`);
  output = output.replace(/[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s"'<>]+/g, match => sanitizeUrl(match, { maxLength: Math.max(limit * 2, 512) }));
  output = output.replace(
    /((?:cookie|set-cookie|authorization|token|access[_-]?token|refresh[_-]?token|password|passwd|pwd|secret|setup[_-]?key|api[_-]?key|signature|session[_-]?id)\s*[=:]\s*)([^\s&;,"']+)/gi,
    (_match, prefix) => `${prefix}${REDACTED_TEXT}`,
  );
  if (output.length > limit) output = `${output.slice(0, limit)}…`;
  return output;
}

function isErrorLike(value) {
  if (value instanceof Error) return true;
  return typeof value.name === 'string' && typeof value.message === 'string' && typeof value.stack === 'string';
}

function readOptions(options) {
  const source = isRecord(options) ? options : {};
  const int = (value, fallback, min, max) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(value)));
  };
  return {
    maxDepth: int(source.maxDepth, 6, 0, 20),
    maxStringLength: int(source.maxStringLength, 300, 16, 10000),
    maxArrayLength: int(source.maxArrayLength, 50, 0, 1000),
    maxKeys: int(source.maxKeys, 100, 1, 1000),
  };
}

function redactAny(value, depth, stack, options) {
  if (value === null) return null;
  const kind = typeof value;
  if (kind === 'string') return sanitizeString(value, options.maxStringLength);
  if (kind === 'number' || kind === 'boolean') return value;
  if (kind === 'undefined') return undefined;
  if (kind === 'bigint') return value.toString();
  if (kind === 'symbol') return String(value);
  if (kind === 'function') return '[Function]';
  if (depth >= options.maxDepth) return '[MaxDepth]';
  if (stack.includes(value)) return '[Circular]';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  stack.push(value);
  let output;
  if (Array.isArray(value)) {
    output = [];
    const limit = Math.min(value.length, options.maxArrayLength);
    for (let index = 0; index < limit; index += 1) output.push(redactAny(value[index], depth + 1, stack, options));
    if (value.length > limit) output.push('[TRUNCATED]');
  } else if (isErrorLike(value)) {
    output = { name: sanitizeString(String(value.name || 'Error'), 80), message: sanitizeString(String(value.message || ''), options.maxStringLength) };
    if (typeof value.code === 'string' || typeof value.code === 'number') output.code = value.code;
  } else {
    output = {};
    const keys = Object.keys(value);
    const limit = Math.min(keys.length, options.maxKeys);
    for (let index = 0; index < limit; index += 1) {
      const key = keys[index];
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (isSensitiveKey(key)) {
        output[key] = REDACTED_TEXT;
      } else {
        let raw;
        try {
          raw = value[key];
        } catch {
          output[key] = '[Unreadable]';
          continue;
        }
        const redacted = redactAny(raw, depth + 1, stack, options);
        if (redacted !== undefined) output[key] = redacted;
      }
    }
    if (keys.length > limit) output['[TRUNCATED]'] = keys.length - limit;
  }
  stack.pop();
  return output;
}

/**
 * 递归脱敏任意日志/诊断载荷：
 * - 敏感键（见 REDACTED_KEYS / isSensitiveKey）整体替换为 [REDACTED]；
 * - 字符串中的 Bearer/Basic 凭据、URL userinfo/敏感查询参数、key=value 凭据被遮蔽；超长截断；
 * - Error 只保留 name/message/code（不含堆栈）；Date 转 ISO；函数/Symbol/BigInt 安全字符串化；
 * - 循环引用 → '[Circular]'，超过 maxDepth → '[MaxDepth]'，数组/对象超限截断；
 * - 不修改入参、不抛异常。
 * @param {*} value
 * @param {{ maxDepth?: number, maxStringLength?: number, maxArrayLength?: number, maxKeys?: number }} [options]
 */
export function redactValue(value, options = {}) {
  return redactAny(value, 0, [], readOptions(options));
}

/** 脱敏单行文本（日志消息、文件名以外的自由文本）；空值返回空串。 */
export function redactText(text, options = {}) {
  if (typeof text !== 'string') return '';
  const resolved = readOptions(options);
  return sanitizeString(text, resolved.maxStringLength);
}
