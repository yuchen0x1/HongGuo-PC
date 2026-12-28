import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApiUrl, createApiClient, DEFAULT_TIMEOUT_MS } from '../src/platform/web/api-client.mjs';

function jsonResponse(envelope, { status = 200, ok = status >= 200 && status < 300 } = {}) {
  return {
    status,
    ok,
    json: async () => envelope,
  };
}

function hangingFetch(_url, init) {
  return new Promise((_resolve, reject) => {
    const signal = init && init.signal;
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    }
  });
}

test('buildApiUrl 拼接 /api 前缀与查询参数', () => {
  assert.equal(buildApiUrl('', '/catalog/home'), '/api/catalog/home');
  assert.equal(buildApiUrl('', 'catalog/home'), '/api/catalog/home');
  assert.equal(buildApiUrl('', '/api/health'), '/api/health');
  assert.equal(buildApiUrl('http://127.0.0.1:8787/', '/search', { q: '红果 短剧', page: 2, empty: '' }), 'http://127.0.0.1:8787/api/search?q=%E7%BA%A2%E6%9E%9C+%E7%9F%AD%E5%89%A7&page=2');
  assert.equal(buildApiUrl('', '/series/a%2Fb/play', { vid: 'v1', quality: 'auto' }), '/api/series/a%2Fb/play?vid=v1&quality=auto');
  assert.equal(DEFAULT_TIMEOUT_MS, 20000);
});

test('get 成功：解析 { ok: true, data } 信封并返回同一 data', async () => {
  const calls = [];
  const client = createApiClient({
    baseUrl: '',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({ ok: true, data: { status: 'ok' } });
    },
  });
  const result = await client.get('/health');
  assert.deepEqual(result, { ok: true, data: { status: 'ok' } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/health');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.Accept, 'application/json');
});

test('get 支持 baseUrl 与 query 对象', async () => {
  const calls = [];
  const client = createApiClient({
    baseUrl: 'https://example.test/',
    fetchImpl: async (url) => {
      calls.push(url);
      return jsonResponse({ ok: true, data: null });
    },
  });
  const result = await client.get('/search', { query: { q: 'a b', page: 1 } });
  assert.deepEqual(result, { ok: true, data: null });
  assert.equal(calls[0], 'https://example.test/api/search?q=a+b&page=1');
});

test('服务端失败信封透传错误码/重试标记，且错误文案不回显完整 URL', async () => {
  const client = createApiClient({
    fetchImpl: async () =>
      jsonResponse(
        {
          ok: false,
          error: {
            code: 'UPSTREAM_ERROR',
            message: '上游失败：https://upstream.example/video?sig=secret-token 不可达',
            retryable: true,
            details: { hint: 'retry' },
          },
        },
        { status: 200 },
      ),
  });
  const result = await client.get('/series/s1/play', { query: { vid: 'v1', quality: 'auto' } });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'UPSTREAM_ERROR');
  assert.equal(result.error.retryable, true);
  assert.equal(result.error.details.hint, 'retry');
  assert.match(result.error.message, /链接已隐藏/);
  assert.doesNotMatch(result.error.message, /sig=secret-token/);
  assert.doesNotMatch(result.error.message, /upstream\.example/);
});

test('HTTP 非 2xx 且响应体不是信封时按状态码映射（404 → NOT_FOUND，500 → UPSTREAM_ERROR）', async () => {
  const notFound = createApiClient({
    fetchImpl: async () => ({
      status: 404,
      ok: false,
      json: async () => {
        throw new SyntaxError('Unexpected token <');
      },
    }),
  });
  const r404 = await notFound.get('/series/missing');
  assert.equal(r404.ok, false);
  assert.equal(r404.error.code, 'NOT_FOUND');
  assert.equal(r404.error.retryable, false);
  assert.doesNotMatch(r404.error.message, /\/api\//);

  const serverError = createApiClient({
    fetchImpl: async () => ({ status: 502, ok: false, json: async () => ({ message: 'bad gateway' }) }),
  });
  const r502 = await serverError.get('/health');
  assert.equal(r502.ok, false);
  assert.equal(r502.error.code, 'UPSTREAM_ERROR');
  assert.equal(r502.error.retryable, true);
});

test('HTTP 500 但响应体是合法失败信封时保留信封错误码', async () => {
  const client = createApiClient({
    fetchImpl: async () => jsonResponse({ ok: false, error: { code: 'UPSTREAM_ERROR', message: '内容源暂不可用' } }, { status: 500 }),
  });
  const result = await client.get('/search', { query: { q: 'x' } });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'UPSTREAM_ERROR');
  assert.equal(result.error.message, '内容源暂不可用');
});

test('2xx 但响应体不是合法 JSON → UPSTREAM_ERROR', async () => {
  const client = createApiClient({
    fetchImpl: async () => ({
      status: 200,
      ok: true,
      json: async () => {
        throw new SyntaxError('Unexpected token');
      },
    }),
  });
  const result = await client.get('/catalog/home');
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'UPSTREAM_ERROR');
});

test('2xx 但响应体缺少 ok 布尔字段 → UPSTREAM_ERROR', async () => {
  const client = createApiClient({ fetchImpl: async () => jsonResponse({ hello: 'world' }) });
  const result = await client.get('/catalog/home');
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'UPSTREAM_ERROR');
});

test('网络失败映射为 NETWORK_ERROR 且不泄露异常里的 URL', async () => {
  const client = createApiClient({
    fetchImpl: async () => {
      throw new TypeError('request to https://secret.example/api/play?sig=abc failed');
    },
  });
  const result = await client.get('/series/s1/play', { query: { vid: 'v1', signature: 'abc' } });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NETWORK_ERROR');
  assert.equal(result.error.retryable, true);
  assert.doesNotMatch(result.error.message, /secret\.example|signature|sig=/);
});

test('超时映射为 TIMEOUT（通过 AbortSignal 中止底层请求）', async () => {
  let capturedSignal = null;
  const client = createApiClient({
    timeoutMs: 30,
    fetchImpl: (url, init) => {
      capturedSignal = init.signal;
      return hangingFetch(url, init);
    },
  });
  const result = await client.get('/catalog/home');
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'TIMEOUT');
  assert.equal(capturedSignal.aborted, true);
});

test('超时映射为 TIMEOUT（即使底层 fetch 完全忽略 signal 也返回）', async () => {
  const client = createApiClient({
    timeoutMs: 20,
    fetchImpl: () => new Promise(() => {}),
  });
  const result = await client.get('/catalog/home');
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'TIMEOUT');
});

test('外部 signal 已中止：立即返回 CANCELLED 且不调用 fetch', async () => {
  let called = 0;
  const controller = new AbortController();
  controller.abort();
  const client = createApiClient({
    fetchImpl: async () => {
      called += 1;
      return jsonResponse({ ok: true, data: null });
    },
  });
  const result = await client.get('/catalog/home', { signal: controller.signal });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'CANCELLED');
  assert.equal(result.error.retryable, false);
  assert.equal(called, 0);
});

test('外部 signal 在请求过程中中止：返回 CANCELLED', async () => {
  const controller = new AbortController();
  const client = createApiClient({ fetchImpl: (url, init) => hangingFetch(url, init) });
  const pending = client.get('/catalog/home', { signal: controller.signal });
  setTimeout(() => controller.abort(), 5);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'CANCELLED');
});

test('fetch 同步抛出异常也被包装为失败信封（不向外抛出）', async () => {
  const client = createApiClient({
    fetchImpl: () => {
      throw new Error('sync boom');
    },
  });
  const result = await client.get('/health');
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NETWORK_ERROR');
});
