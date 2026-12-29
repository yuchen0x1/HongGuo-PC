// HongGuo 无头服务端 HTTP 应用（纯 Node 22 ESM，零 Electron 依赖）。
// 路由与契约见 .local/analysis/wave1/CONTRACTS.md §5 与 docs/cross-platform-architecture.md。
// 只依赖 Node 内置模块、src/core/result.mjs、src/core/version.mjs 与注入的 provider/sync 服务；
// src/native 仅由 content/upstream-provider.mjs 在需要时懒加载，本文件不直接触碰。
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ok, fail, toFailure } from '../src/core/result.mjs';
import { PRODUCT_VERSION, CORE_PROTOCOL_VERSION, SYNC_PROTOCOL_VERSION } from '../src/core/version.mjs';
import { createUpstreamProvider } from './content/provider.mjs';
import { createSyncService } from './sync/index.mjs';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(SERVER_DIR, '..');
const DEFAULT_DATA_DIR = path.join(ROOT_DIR, 'data');
const DEFAULT_WEB_DIR = path.join(ROOT_DIR, 'dist-web');
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8787;
const DEFAULT_REQUEST_TIMEOUT_MS = 30000;
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const WEB_NOT_BUILT_MESSAGE = 'Web 前端资源尚未构建：请先运行 npm run build:web';

const CSP = [
  "default-src 'self'",
  "img-src 'self' data: https: http:",
  "media-src 'self' blob: https: http:",
  "connect-src 'self' https: http:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
].join('; ');
const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()';

const CODE_STATUS = Object.freeze({
  CANCELLED: 499,
  VALIDATION_ERROR: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  NETWORK_ERROR: 502,
  TIMEOUT: 504,
  UPSTREAM_ERROR: 502,
  AUTH_REQUIRED: 401,
  PERMISSION_DENIED: 403,
  RATE_LIMITED: 429,
  UNSUPPORTED: 501,
  CAPABILITY_UNAVAILABLE: 501,
  QUALITY_UNAVAILABLE: 422,
  STORAGE_ERROR: 500,
  SECURE_STORE_UNAVAILABLE: 501,
  PROTOCOL_INCOMPATIBLE: 400,
  NOT_IMPLEMENTED: 501,
  CURSOR_EXPIRED: 409,
  INTERNAL: 500,
});

// 同步服务返回的 headers 不允许覆盖这些由服务端统一管理的响应头。
const PROTECTED_RESPONSE_HEADERS = new Set([
  'content-type', 'content-length', 'cache-control', 'x-content-type-options', 'referrer-policy',
  'x-frame-options', 'content-security-policy', 'permissions-policy', 'x-request-id', 'connection', 'transfer-encoding',
]);

const CONTENT_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm',
});

const LOG_LEVELS = Object.freeze({ silent: -1, error: 0, warn: 1, info: 2, debug: 3 });

function statusForCode(code) {
  return CODE_STATUS[code] || 500;
}

function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
}

function sendJson(res, status, payload, extraHeaders) {
  if (res.writableEnded || res.destroyed) return;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', String(body.length));
  res.setHeader('Cache-Control', 'no-store');
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [key, value] of Object.entries(extraHeaders)) {
      const lower = key.toLowerCase();
      if (lower === 'content-type' || lower === 'content-length' || lower === 'cache-control') continue;
      res.setHeader(key, value);
    }
  }
  res.end(body);
}

function sendText(res, status, text, extraHeaders) {
  if (res.writableEnded || res.destroyed) return;
  const body = Buffer.from(text, 'utf8');
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Length', String(body.length));
  res.setHeader('Cache-Control', 'no-store');
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [key, value] of Object.entries(extraHeaders)) res.setHeader(key, value);
  }
  res.end(body);
}

function envelopeResponse(envelope, status) {
  let finalStatus = status;
  if (!Number.isInteger(finalStatus)) {
    finalStatus = envelope && envelope.ok === false && envelope.error ? statusForCode(envelope.error.code) : 200;
  }
  return { status: finalStatus, envelope };
}

function methodNotAllowed(allow) {
  return { status: 405, envelope: fail('UNSUPPORTED', '不支持的请求方法', { retryable: false }), headers: { Allow: allow.join(', ') } };
}

function abortEnvelope(signal) {
  if (signal?.reason === 'timeout') return fail('TIMEOUT', '请求处理超时，请稍后重试', { retryable: true });
  return fail('CANCELLED', '请求已取消');
}

function searchParamsToObject(searchParams) {
  const result = {};
  for (const [key, value] of searchParams.entries()) {
    if (!Object.prototype.hasOwnProperty.call(result, key)) result[key] = value;
  }
  return result;
}

function normalizeHeaders(rawHeaders) {
  const headers = {};
  if (!rawHeaders || typeof rawHeaders !== 'object') return headers;
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (value === undefined) continue;
    headers[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
  }
  return headers;
}

// 把一个 promise 与请求取消信号赛跑；signal 中止时立即返回 { aborted: true }，避免挂起的上游拖住响应。
function withAbort(promise, signal) {
  if (!signal) {
    return Promise.resolve(promise).then(value => ({ aborted: false, value }), error => ({ aborted: false, error }));
  }
  if (signal.aborted) {
    Promise.resolve(promise).catch(() => {});
    return Promise.resolve({ aborted: true });
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const onAbort = () => done({ aborted: true });
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(
      value => done({ aborted: false, value }),
      error => done({ aborted: false, error }),
    );
  });
}

// 读取 JSON 请求体：上限 maxBodyBytes，超出、非法 JSON、客户端中断分别返回原因。
function readJsonBody(req, limitBytes, signal) {
  return new Promise((resolve) => {
    let settled = false;
    let total = 0;
    const chunks = [];
    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
      req.off('close', onClose);
      signal?.removeEventListener('abort', onAborted);
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const onAborted = () => finish({ ok: false, reason: 'aborted' });
    const onError = () => finish({ ok: false, reason: 'aborted' });
    const onData = (chunk) => {
      total += chunk.length;
      if (total > limitBytes) { finish({ ok: false, reason: 'too_large' }); return; }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (total === 0) { finish({ ok: true, value: undefined }); return; }
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) { finish({ ok: true, value: undefined }); return; }
      try {
        finish({ ok: true, value: JSON.parse(text) });
      } catch {
        finish({ ok: false, reason: 'invalid_json' });
      }
    };
    const onClose = () => { if (!req.complete) finish({ ok: false, reason: 'aborted' }); };
    if (signal?.aborted) { finish({ ok: false, reason: 'aborted' }); return; }
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limitBytes) { finish({ ok: false, reason: 'too_large' }); return; }
    signal?.addEventListener('abort', onAborted, { once: true });
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
    req.on('close', onClose);
  });
}

// 静态路径分段解码：返回 null 表示不安全（穿越、点文件、控制字符、反斜杠等）。
// 解码失败抛出 URIError，由调用方映射为 400。
function decodeStaticPath(pathname) {
  if (typeof pathname !== 'string' || pathname.length > 2048) return null;
  const segments = [];
  for (const raw of pathname.split('/')) {
    if (raw === '') continue;
    let segment;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      const error = new Error('路径编码无效');
      error.code = 'BAD_ENCODING';
      throw error;
    }
    if (segment === '' || segment === '.') continue;
    if (segment === '..' || segment.startsWith('.')) return null;
    if (/[\\/\0]/.test(segment)) return null;
    if (/^[A-Za-z]:/.test(segment)) return null;
    segments.push(segment);
  }
  return segments;
}

function contentTypeFor(relPath) {
  const ext = path.extname(relPath).toLowerCase();
  return CONTENT_TYPES[ext] || 'application/octet-stream';
}

function normalizeLogLevel(value) {
  const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return Object.prototype.hasOwnProperty.call(LOG_LEVELS, key) ? key : 'info';
}

export function createApp(options = {}) {
  const now = typeof options.clock === 'function' ? options.clock : () => Date.now();
  const dataDir = path.resolve(typeof options.dataDir === 'string' && options.dataDir ? options.dataDir : DEFAULT_DATA_DIR);
  const webDir = path.resolve(typeof options.webDir === 'string' && options.webDir ? options.webDir : DEFAULT_WEB_DIR);
  const requestTimeoutMs = Number.isFinite(options.requestTimeoutMs) && options.requestTimeoutMs > 0
    ? options.requestTimeoutMs : DEFAULT_REQUEST_TIMEOUT_MS;
  const maxBodyBytes = Number.isFinite(options.maxBodyBytes) && options.maxBodyBytes > 0
    ? options.maxBodyBytes : DEFAULT_MAX_BODY_BYTES;
  const setupKey = typeof options.setupKey === 'string' ? options.setupKey : '';

  const provider = options.provider && typeof options.provider === 'object' ? options.provider : createUpstreamProvider();
  const syncService = options.syncService && typeof options.syncService.handle === 'function'
    ? options.syncService
    : createSyncService({ dataDir: path.join(dataDir, 'sync'), clock: now, setupKey });

  const logThreshold = LOG_LEVELS[normalizeLogLevel(options.logLevel)];
  const externalLogger = options.logger && (typeof options.logger === 'function' || typeof options.logger === 'object')
    ? options.logger : null;

  // 结构化日志：绝不记录 Authorization/Cookie/查询串/请求头/上游签名地址。
  function log(level, fields) {
    const record = { time: new Date(now()).toISOString(), level, ...fields };
    if (externalLogger) {
      try {
        if (typeof externalLogger === 'function') externalLogger(record);
        else if (typeof externalLogger[level] === 'function') externalLogger[level](record);
        else if (typeof externalLogger.log === 'function') externalLogger.log(record);
      } catch { /* 日志输出失败不影响请求 */ }
      return;
    }
    if (logThreshold < 0 || (LOG_LEVELS[level] ?? 99) > logThreshold) return;
    const line = JSON.stringify(record);
    if (level === 'error' || level === 'warn') console.error(line);
    else console.log(line);
  }

  function providerName() {
    try { return typeof provider?.name === 'string' ? provider.name : 'provider'; } catch { return 'provider'; }
  }

  function providerCapabilities() {
    let caps = {};
    try { caps = provider && typeof provider.capabilities === 'object' && provider.capabilities ? provider.capabilities : {}; } catch { caps = {}; }
    return { search: caps.search === true, catalog: caps.catalog === true, playback: caps.playback === true };
  }

  // 同步能力探测：仅当同步服务 /health 返回 200 且 ok 信封为真时报告 sync: true（占位实现 501 → false）。
  let syncAvailabilityPromise = null;
  function syncAvailability() {
    if (syncAvailabilityPromise) return syncAvailabilityPromise;
    const handle = syncService && typeof syncService.handle === 'function' ? syncService.handle : null;
    if (!handle) {
      syncAvailabilityPromise = Promise.resolve(false);
      return syncAvailabilityPromise;
    }
    syncAvailabilityPromise = Promise.resolve()
      .then(() => handle.call(syncService, { method: 'GET', path: '/health', query: {}, headers: {}, body: undefined }))
      .then(result => Boolean(result && result.status === 200 && result.body && result.body.ok === true))
      .catch(() => false);
    return syncAvailabilityPromise;
  }

  async function healthEnvelope(signal) {
    const caps = providerCapabilities();
    const probe = await withAbort(syncAvailability(), signal);
    if (probe.aborted) return abortEnvelope(signal);
    const sync = 'error' in probe ? false : probe.value === true;
    return ok({
      status: 'ok',
      name: 'hongguo-server',
      version: PRODUCT_VERSION,
      protocol: { core: CORE_PROTOCOL_VERSION, sync: SYNC_PROTOCOL_VERSION },
      capabilities: { search: caps.search, catalog: caps.catalog, playback: caps.playback, sync, serverDownloads: false },
    });
  }

  async function callProvider(name, args, signal) {
    let fn = null;
    try { fn = provider && typeof provider[name] === 'function' ? provider[name] : null; } catch { fn = null; }
    if (!fn) return fail('UNSUPPORTED', '当前服务端未提供该能力', { retryable: false, source: providerName() });
    const outcome = await withAbort(Promise.resolve().then(() => fn.call(provider, { ...args, signal })), signal);
    if (outcome.aborted) return abortEnvelope(signal);
    if ('error' in outcome) return toFailure(outcome.error, { code: 'UPSTREAM_ERROR', source: providerName() });
    const result = outcome.value;
    if (result && result.ok === true) return result;
    if (result && result.ok === false && result.error && typeof result.error === 'object' && typeof result.error.code === 'string') return result;
    return fail('UPSTREAM_ERROR', '内容服务返回了无效响应', { source: providerName() });
  }

  function normalizeSyncResult(out) {
    if (!out || typeof out !== 'object' || !Number.isInteger(out.status) || out.status < 100 || out.status > 599
      || !out.body || typeof out.body !== 'object') {
      return envelopeResponse(fail('INTERNAL', '同步服务返回了无效响应'), 500);
    }
    const headers = {};
    if (out.headers && typeof out.headers === 'object') {
      for (const [key, value] of Object.entries(out.headers)) {
        if (!/^[A-Za-z0-9-]+$/.test(key) || PROTECTED_RESPONSE_HEADERS.has(key.toLowerCase())) continue;
        if (typeof value === 'string' || typeof value === 'number') headers[key] = String(value);
      }
    }
    return { status: out.status, envelope: out.body, headers };
  }

  async function dispatchApi({ req, method, pathname, url, signal, requestId }) {
    const query = searchParamsToObject(url.searchParams);
    try {
      if (pathname === '/api/health') {
        if (method !== 'GET') return methodNotAllowed(['GET']);
        return envelopeResponse(await healthEnvelope(signal));
      }
      if (pathname === '/api/catalog/home') {
        if (method !== 'GET') return methodNotAllowed(['GET']);
        return envelopeResponse(await callProvider('home', { signal }, signal));
      }
      if (pathname === '/api/search') {
        if (method !== 'GET') return methodNotAllowed(['GET']);
        const rawQuery = typeof query.q === 'string' ? query.q.trim() : '';
        if (!rawQuery) return envelopeResponse(ok({ items: [], page: 1, pageSize: 20, hasMore: false }));
        if (rawQuery.length > 200) {
          return envelopeResponse(fail('VALIDATION_ERROR', '搜索词长度需在 1 至 200 字之间'), 400);
        }
        let page = 1;
        if (query.page !== undefined && query.page !== '') {
          if (!/^\d{1,3}$/.test(query.page)) return envelopeResponse(fail('VALIDATION_ERROR', 'page 参数无效'), 400);
          page = Number(query.page);
          if (page < 1 || page > 50) return envelopeResponse(fail('VALIDATION_ERROR', 'page 参数需在 1 至 50 之间'), 400);
        }
        return envelopeResponse(await callProvider('search', { query: rawQuery, page, signal }, signal));
      }
      const seriesMatch = /^\/api\/series\/([^/]+)$/.exec(pathname);
      if (seriesMatch) {
        if (method !== 'GET') return methodNotAllowed(['GET']);
        const seriesId = decodeURIComponent(seriesMatch[1]).trim();
        if (!seriesId || seriesId.length > 100) return envelopeResponse(fail('VALIDATION_ERROR', '剧集标识无效'), 400);
        return envelopeResponse(await callProvider('series', { seriesId, signal }, signal));
      }
      const playMatch = /^\/api\/series\/([^/]+)\/play$/.exec(pathname);
      if (playMatch) {
        if (method !== 'GET') return methodNotAllowed(['GET']);
        const seriesId = decodeURIComponent(playMatch[1]).trim();
        if (!seriesId || seriesId.length > 100) return envelopeResponse(fail('VALIDATION_ERROR', '剧集标识无效'), 400);
        const vid = typeof query.vid === 'string' ? query.vid.trim() : '';
        if (!vid) return envelopeResponse(fail('VALIDATION_ERROR', '缺少 vid 参数'), 400);
        if (vid.length > 100) return envelopeResponse(fail('VALIDATION_ERROR', 'vid 参数无效'), 400);
        const quality = typeof query.quality === 'string' && query.quality.trim() ? query.quality.trim() : 'auto';
        if (quality.length > 16) return envelopeResponse(fail('VALIDATION_ERROR', 'quality 参数无效'), 400);
        return envelopeResponse(await callProvider('play', { seriesId, vid, quality, signal }, signal));
      }
      if (pathname === '/api/sync' || pathname.startsWith('/api/sync/')) {
        if (!syncService || typeof syncService.handle !== 'function') {
          return envelopeResponse(fail('UNSUPPORTED', '同步服务未启用', { retryable: false }), 501);
        }
        const subPath = pathname.slice('/api/sync'.length) || '/';
        const headers = normalizeHeaders(req.headers);
        const bodyResult = await readJsonBody(req, maxBodyBytes, signal);
        if (!bodyResult.ok) {
          if (bodyResult.reason === 'too_large') {
            req.resume();
            return envelopeResponse(fail('VALIDATION_ERROR', '请求体过大，超过 1 MiB 上限'), 413);
          }
          if (bodyResult.reason === 'invalid_json') return envelopeResponse(fail('VALIDATION_ERROR', '请求体不是合法的 JSON'), 400);
          return envelopeResponse(abortEnvelope(signal));
        }
        const outcome = await withAbort(
          Promise.resolve().then(() => syncService.handle({
            method, path: subPath, query, headers, body: bodyResult.value,
          })),
          signal,
        );
        if (outcome.aborted) return envelopeResponse(abortEnvelope(signal));
        if ('error' in outcome) {
          const safe = toFailure(outcome.error, { code: 'INTERNAL', source: 'sync' });
          log('error', { msg: 'sync handler threw', requestId, code: safe.error.code, message: safe.error.message });
          return envelopeResponse(fail('INTERNAL', '同步服务内部错误'), 500);
        }
        return normalizeSyncResult(outcome.value);
      }
      return envelopeResponse(fail('NOT_FOUND', '接口不存在'), 404);
    } catch (error) {
      if (error instanceof URIError || error?.code === 'BAD_ENCODING') {
        return envelopeResponse(fail('VALIDATION_ERROR', '请求路径编码无效'), 400);
      }
      throw error;
    }
  }

  let webRealPromise = null;
  function webRootReal() {
    if (!webRealPromise) webRealPromise = fsp.realpath(webDir).catch(() => null);
    return webRealPromise;
  }

  async function locateFile(relPath, rootReal) {
    if (!rootReal) return { kind: 'missing' };
    const target = path.resolve(webDir, ...relPath.split('/'));
    const prefix = webDir.endsWith(path.sep) ? webDir : `${webDir}${path.sep}`;
    if (target !== webDir && !target.startsWith(prefix)) return { kind: 'forbidden' };
    let real;
    try { real = await fsp.realpath(target); } catch { return { kind: 'missing' }; }
    if (real !== rootReal && !real.startsWith(`${rootReal}${path.sep}`)) return { kind: 'forbidden' };
    let stat;
    try { stat = await fsp.stat(real); } catch { return { kind: 'missing' }; }
    if (!stat.isFile()) return { kind: 'missing' };
    return { kind: 'file', path: real, size: stat.size };
  }

  async function serveStatic(req, res, method, pathname) {
    if (method !== 'GET' && method !== 'HEAD') {
      sendText(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
      return;
    }
    const segments = decodeStaticPath(pathname);
    if (segments === null) { sendText(res, 403, 'Forbidden'); return; }
    const rootReal = await webRootReal();
    let rel = segments.join('/');
    let located = rel ? await locateFile(rel, rootReal) : { kind: 'missing' };
    if (located.kind === 'forbidden') { sendText(res, 403, 'Forbidden'); return; }
    if (located.kind === 'missing') {
      const wantsHtml = /\btext\/html\b/i.test(String(req.headers.accept || ''));
      if (rel === '' || wantsHtml) {
        located = await locateFile('index.html', rootReal);
        if (located.kind === 'forbidden') { sendText(res, 403, 'Forbidden'); return; }
        if (located.kind === 'missing') { sendText(res, 503, WEB_NOT_BUILT_MESSAGE); return; }
        rel = 'index.html';
      } else {
        sendText(res, 404, 'Not Found');
        return;
      }
    }
    const cacheControl = rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
    res.statusCode = 200;
    res.setHeader('Content-Type', contentTypeFor(rel));
    res.setHeader('Content-Length', String(located.size));
    res.setHeader('Cache-Control', cacheControl);
    if (method === 'HEAD') { res.end(); return; }
    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (done) return; done = true; resolve(); };
      const stream = fs.createReadStream(located.path);
      stream.on('error', () => {
        if (!res.headersSent) sendText(res, 500, 'Internal Server Error');
        else res.destroy();
        finish();
      });
      res.on('close', () => { stream.destroy(); finish(); });
      stream.on('end', finish);
      stream.pipe(res);
    });
  }

  async function handleRequest(req, res) {
    const startedAt = now();
    const requestId = randomUUID();
    const method = String(req.method || 'GET').toUpperCase();
    let pathname = '';
    let code = '';
    const controller = new AbortController();
    let timer = null;

    applySecurityHeaders(res);
    res.setHeader('X-Request-Id', requestId);

    try {
      let url;
      try {
        url = new URL(req.url || '/', 'http://localhost');
      } catch {
        sendJson(res, 400, fail('VALIDATION_ERROR', '请求地址无效'), { 'X-Request-Id': requestId });
        return;
      }
      pathname = url.pathname;
      if (requestTimeoutMs > 0) {
        timer = setTimeout(() => { if (!controller.signal.aborted) controller.abort('timeout'); }, requestTimeoutMs);
      }
      res.on('close', () => {
        if (!res.writableFinished && !controller.signal.aborted) controller.abort('client');
      });

      if (pathname === '/api' || pathname.startsWith('/api/')) {
        const out = await dispatchApi({ req, method, pathname, url, signal: controller.signal, requestId });
        if (out.envelope && out.envelope.ok === false && out.envelope.error) code = String(out.envelope.error.code || '');
        sendJson(res, out.status, out.envelope, out.headers);
      } else {
        await serveStatic(req, res, method, pathname);
      }
    } catch (error) {
      const safe = toFailure(error, { code: 'INTERNAL', source: 'server' });
      code = safe.error.code;
      log('error', { msg: 'request failed', requestId, method, pathname, code: safe.error.code, message: safe.error.message });
      if (!res.headersSent) {
        if (pathname === '/api' || pathname.startsWith('/api/')) {
          // 未预期异常只记录脱敏后的服务端日志，响应统一为不含异常/堆栈信息的通用信封。
          sendJson(res, statusForCode(safe.error.code), fail('INTERNAL', '服务器内部错误', { source: 'server' }), { 'X-Request-Id': requestId });
        } else {
          sendText(res, 500, 'Internal Server Error');
        }
      } else if (!res.writableEnded) {
        res.destroy();
      }
    } finally {
      if (timer) clearTimeout(timer);
      const durationMs = Math.max(0, Math.round((now() - startedAt) * 1000) / 1000);
      // 只记录方法、路径、状态、耗时与请求 ID；不记录查询串、请求头或请求体。
      log('info', {
        msg: 'request',
        requestId,
        method,
        pathname: pathname || '/',
        status: res.statusCode,
        durationMs,
        ...(code ? { code } : {}),
        ...(res.writableFinished ? {} : { aborted: true }),
      });
    }
  }

  let server = null;
  let closePromise = null;

  function handler(req, res) {
    handleRequest(req, res).catch((error) => {
      const safe = toFailure(error, { code: 'INTERNAL', source: 'server' });
      log('error', { msg: 'unhandled request error', code: safe.error.code, message: safe.error.message });
      try {
        if (!res.headersSent) sendJson(res, 500, fail('INTERNAL', '服务器内部错误'));
        else if (!res.writableEnded) res.destroy();
      } catch { /* 已无法响应 */ }
    });
  }

  function start({ host = DEFAULT_HOST, port = DEFAULT_PORT } = {}) {
    if (server) return Promise.reject(new Error('服务器已经启动'));
    const srv = http.createServer((req, res) => handler(req, res));
    srv.on('clientError', (error, socket) => {
      if (socket && socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    });
    srv.keepAliveTimeout = 5000;
    return new Promise((resolve, reject) => {
      const onError = (error) => {
        srv.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        srv.off('error', onError);
        srv.on('error', (error) => {
          log('error', { msg: 'server error', code: error?.code || 'UNKNOWN' });
        });
        server = srv;
        const address = srv.address();
        const actualPort = address && typeof address === 'object' ? address.port : port;
        const hostLabel = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
        resolve({ server: srv, host, port: actualPort, url: `http://${hostLabel}:${actualPort}` });
      };
      srv.once('error', onError);
      srv.once('listening', onListening);
      srv.listen(port, host);
    });
  }

  async function close() {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      const srv = server;
      server = null;
      if (srv) {
        await new Promise((resolve) => {
          let settled = false;
          const done = () => { if (!settled) { settled = true; resolve(); } };
          try { srv.close(done); } catch { done(); }
          srv.closeIdleConnections?.();
          srv.closeAllConnections?.();
        });
      }
      if (syncService && typeof syncService.close === 'function') {
        try { await syncService.close(); } catch { /* 关闭错误不影响退出 */ }
      }
    })();
    return closePromise;
  }

  return {
    handler,
    start,
    close,
    provider,
    syncService,
    dataDir,
    webDir,
    get server() { return server; },
  };
}

export default createApp;
