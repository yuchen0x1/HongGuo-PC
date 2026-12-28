// 无头服务端 HTTP 应用测试：路由信封、静态托管安全、同步挂载、日志脱敏（node --test）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  createRunDir, createWebFixture, createFakeProvider, createFakeSync, startTestApp, rawRequest, delay,
  HOME_MARKER, ASSET_MARKER, DOTFILE_SECRET,
} from './helpers.mjs';
import { ok, fail } from '../../src/core/result.mjs';
import { PRODUCT_VERSION } from '../../src/core/version.mjs';

const runDir = createRunDir('app');
const webDir = path.join(runDir, 'web');
const fixture = createWebFixture(webDir);
const emptyWebDir = path.join(runDir, 'empty-web');
fs.mkdirSync(emptyWebDir, { recursive: true });
const dataDir = path.join(runDir, 'data');
fs.mkdirSync(dataDir, { recursive: true });

test('GET /api/health 返回 ok 信封、版本协议与注入的 provider 能力（含安全响应头）', async (t) => {
  const { provider } = createFakeProvider({ capabilities: { playback: false } });
  const { service: syncService, state: syncState } = createFakeSync();
  const { baseUrl } = await startTestApp(t, { dataDir, webDir, provider, syncService });
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/json/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.ok(res.headers.get('x-request-id'));
  const csp = res.headers.get('content-security-policy') || '';
  for (const directive of [
    "default-src 'self'", "img-src 'self' data: https: http:", "media-src 'self' blob: https: http:",
    "connect-src 'self' https: http:", "style-src 'self' 'unsafe-inline'", "script-src 'self'",
    "worker-src 'self'", "manifest-src 'self'", "frame-ancestors 'none'",
  ]) assert.ok(csp.includes(directive), `CSP 缺少 ${directive}`);
  const permissions = res.headers.get('permissions-policy') || '';
  assert.ok(permissions.includes('camera=()'));
  assert.ok(permissions.includes('geolocation=()'));
  const json = await res.json();
  assert.deepEqual(json, {
    ok: true,
    data: {
      status: 'ok',
      name: 'hongguo-server',
      version: PRODUCT_VERSION,
      protocol: { core: '1.0', sync: '1.0' },
      capabilities: { search: true, catalog: true, playback: false, sync: true, serverDownloads: false },
    },
  });
  assert.equal(json.data.version, '6.56.0');
  // 同步能力探测命中注入的 syncService /health（200 ok）。
  assert.equal(syncState.calls.length, 1);
  assert.equal(syncState.calls[0].method, 'GET');
  assert.equal(syncState.calls[0].path, '/health');
});

test('默认装配：不注入 provider/sync 时 health 仍 200，能力为真实布尔值', async (t) => {
  const defaultDataDir = path.join(runDir, 'data-default');
  const { baseUrl } = await startTestApp(t, { dataDir: defaultDataDir, webDir, logger: () => {} });
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.data.status, 'ok');
  assert.equal(json.data.version, PRODUCT_VERSION);
  for (const key of ['search', 'catalog', 'playback', 'sync']) {
    assert.equal(typeof json.data.capabilities[key], 'boolean', `${key} 应为布尔值`);
  }
  assert.equal(json.data.capabilities.serverDownloads, false);
  // 默认 provider 的上游搜索当前不可用（HTTP 444）时必须优雅失败为失败信封而非崩溃。
  const search = await fetch(`${baseUrl}/api/search?q=${encodeURIComponent('测试')}`);
  assert.equal(search.status, 502);
  const searchJson = await search.json();
  assert.equal(searchJson.ok, false);
  assert.equal(searchJson.error.code, 'UPSTREAM_ERROR');
  assert.ok(!/https?:\/\//.test(JSON.stringify(searchJson)), '失败信封不应包含上游 URL');
  const home = await fetch(`${baseUrl}/api/catalog/home`);
  assert.equal(home.status, 200);
  assert.deepEqual((await home.json()).data, { sections: [] });
});

test('provider 缺方法或 sync 返回 501 时能力如实为 false', async (t) => {
  const provider = {
    name: 'partial',
    capabilities: { search: false, catalog: false, playback: false },
    async search() { return ok({ items: [], page: 1, pageSize: 20, hasMore: false }); },
  };
  const { service: syncService } = createFakeSync({
    handle: async () => ({ status: 501, body: fail('NOT_IMPLEMENTED', '同步服务尚未就绪') }),
  });
  const { baseUrl } = await startTestApp(t, { dataDir, webDir, provider, syncService });
  const health = await (await fetch(`${baseUrl}/api/health`)).json();
  assert.deepEqual(health.data.capabilities, { search: false, catalog: false, playback: false, sync: false, serverDownloads: false });
  const home = await fetch(`${baseUrl}/api/catalog/home`);
  assert.equal(home.status, 501);
  assert.equal((await home.json()).error.code, 'UNSUPPORTED');
});

test('GET /api/catalog/home 透传 provider 的 sections', async (t) => {
  const sections = [{ id: 'hot', title: '热播', items: [] }];
  const { provider, calls } = createFakeProvider({ home: async () => ok({ sections }) });
  const { baseUrl } = await startTestApp(t, { dataDir, webDir, provider, syncService: createFakeSync().service });
  const res = await fetch(`${baseUrl}/api/catalog/home`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, data: { sections } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'home');
  assert.equal(typeof calls[0].args.signal?.aborted, 'boolean');
});

test('GET /api/search：成功入参、缺 q 短路、非法参数 400', async (t) => {
  const item = {
    seriesId: '123456789', title: '测试剧', coverUrl: 'https://example.com/c.jpg', summary: '',
    totalEpisodes: 80, sourceIds: ['fake-provider'], updatedAt: 0,
  };
  const { provider, calls } = createFakeProvider({
    search: async ({ query, page }) => ok({ items: [item], page, pageSize: 20, hasMore: true }),
  });
  const { baseUrl } = await startTestApp(t, { dataDir, webDir, provider, syncService: createFakeSync().service });

  const okRes = await fetch(`${baseUrl}/api/search?q=${encodeURIComponent('  测试 剧  ')}&page=2`);
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await okRes.json(), { ok: true, data: { items: [item], page: 2, pageSize: 20, hasMore: true } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.query, '测试 剧');
  assert.equal(calls[0].args.page, 2);

  calls.length = 0;
  const emptyRes = await fetch(`${baseUrl}/api/search`);
  assert.equal(emptyRes.status, 200);
  assert.deepEqual(await emptyRes.json(), { ok: true, data: { items: [], page: 1, pageSize: 20, hasMore: false } });
  const blankRes = await fetch(`${baseUrl}/api/search?q=%20%20`);
  assert.deepEqual(await blankRes.json(), { ok: true, data: { items: [], page: 1, pageSize: 20, hasMore: false } });
  assert.equal(calls.length, 0, '缺 q 时不应调用 provider');

  const longRes = await fetch(`${baseUrl}/api/search?q=${'a'.repeat(201)}`);
  assert.equal(longRes.status, 400);
  assert.equal((await longRes.json()).error.code, 'VALIDATION_ERROR');
  const badPage = await fetch(`${baseUrl}/api/search?q=abc&page=0`);
  assert.equal(badPage.status, 400);
  assert.equal((await badPage.json()).error.code, 'VALIDATION_ERROR');
  const badPage2 = await fetch(`${baseUrl}/api/search?q=abc&page=1.5`);
  assert.equal(badPage2.status, 400);
  assert.equal(calls.length, 0);
});

test('GET /api/search：provider 返回失败信封或抛出异常均映射为安全失败信封', async (t) => {
  const failing = createFakeProvider({ search: async () => fail('UPSTREAM_ERROR', '上游搜索暂不可用') });
  const app1 = await startTestApp(t, { dataDir, webDir, provider: failing.provider, syncService: createFakeSync().service });
  const res1 = await fetch(`${app1.baseUrl}/api/search?q=abc`);
  assert.equal(res1.status, 502);
  const body1 = await res1.json();
  assert.equal(body1.ok, false);
  assert.equal(body1.error.code, 'UPSTREAM_ERROR');
  assert.equal(body1.error.message, '上游搜索暂不可用');
  assert.equal(body1.error.retryable, true);

  const throwing = createFakeProvider({
    search: async () => { throw new Error('boom https://secret.example/api?sig=SECRET123'); },
  });
  const app2 = await startTestApp(t, { dataDir, webDir, provider: throwing.provider, syncService: createFakeSync().service });
  const res2 = await fetch(`${app2.baseUrl}/api/search?q=abc`);
  assert.equal(res2.status, 502);
  const text = await res2.text();
  assert.ok(!text.includes('SECRET123'), '不应泄露带签名 URL');
  const json = JSON.parse(text);
  assert.equal(json.ok, false);
  assert.equal(json.error.code, 'UPSTREAM_ERROR');
  assert.ok(json.error.message.includes('[链接已隐藏]'));
});

test('GET /api/series/:id：成功与 NOT_FOUND、非法编码 400、方法 405', async (t) => {
  const { provider, calls } = createFakeProvider({
    series: async ({ seriesId }) => (seriesId === '123456'
      ? ok({
        series: { seriesId, title: '示例剧', coverUrl: '', summary: '', totalEpisodes: 2, sourceIds: ['fake'], updatedAt: 0 },
        episodes: [{ seriesId, vid: '1001', vidIndex: 1, title: '第一集', durationSec: 0, access: '', sourceId: 'fake' }],
      })
      : fail('NOT_FOUND', '未找到该剧集')),
  });
  const { baseUrl } = await startTestApp(t, { dataDir, webDir, provider, syncService: createFakeSync().service });

  const okRes = await fetch(`${baseUrl}/api/series/123456`);
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.ok, true);
  assert.equal(okJson.data.series.seriesId, '123456');
  assert.equal(okJson.data.episodes.length, 1);
  assert.equal(calls[0].args.seriesId, '123456');

  const missing = await fetch(`${baseUrl}/api/series/999`);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, 'NOT_FOUND');

  const badEncoding = await rawRequest(baseUrl, { path: '/api/series/%E0%A4%A' });
  assert.equal(badEncoding.status, 400);
  assert.equal(badEncoding.json.error.code, 'VALIDATION_ERROR');

  const wrongMethod = await fetch(`${baseUrl}/api/series/123456`, { method: 'POST' });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'GET');
  assert.equal((await wrongMethod.json()).error.code, 'UNSUPPORTED');
});

test('GET /api/series/:id/play：成功入参、缺 vid 400、provider 错误码映射', async (t) => {
  const playResult = ok({
    seriesId: '123456', vid: '1001',
    sources: [{ url: 'https://media.example/video.mp4', type: 'mp4', quality: '720p' }],
  });
  const { provider, calls } = createFakeProvider({ play: async () => playResult });
  const { baseUrl } = await startTestApp(t, { dataDir, webDir, provider, syncService: createFakeSync().service });

  const okRes = await fetch(`${baseUrl}/api/series/123456/play?vid=1001&quality=720p`);
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { ok: true, data: playResult.data });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.seriesId, '123456');
  assert.equal(calls[0].args.vid, '1001');
  assert.equal(calls[0].args.quality, '720p');

  const defaultQuality = await fetch(`${baseUrl}/api/series/123456/play?vid=1001`);
  assert.equal(defaultQuality.status, 200);
  assert.equal(calls[1].args.quality, 'auto');

  const missingVid = await fetch(`${baseUrl}/api/series/123456/play`);
  assert.equal(missingVid.status, 400);
  assert.equal((await missingVid.json()).error.code, 'VALIDATION_ERROR');
  assert.equal(calls.length, 2, '缺 vid 不应调用 provider');

  const cases = [
    ['QUALITY_UNAVAILABLE', 422],
    ['UNSUPPORTED', 501],
    ['TIMEOUT', 504],
    ['NOT_FOUND', 404],
    ['UPSTREAM_ERROR', 502],
  ];
  for (const [code, expectedStatus] of cases) {
    const fake = createFakeProvider({ play: async () => fail(code, `模拟失败 ${code}`) });
    const started = await startTestApp(t, { dataDir, webDir, provider: fake.provider, syncService: createFakeSync().service });
    const res = await fetch(`${started.baseUrl}/api/series/123456/play?vid=1001`);
    assert.equal(res.status, expectedStatus, `${code} 状态码`);
    const json = await res.json();
    assert.equal(json.ok, false);
    assert.equal(json.error.code, code);
  }

  const throwing = createFakeProvider({ play: async () => { throw new Error('play exploded'); } });
  const started = await startTestApp(t, { dataDir, webDir, provider: throwing.provider, syncService: createFakeSync().service });
  const res = await fetch(`${started.baseUrl}/api/series/123456/play?vid=1001`);
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error.code, 'UPSTREAM_ERROR');
});

test('未知 /api/* 404 信封；已知路由方法不允许 405 信封', async (t) => {
  const { provider } = createFakeProvider();
  const { baseUrl } = await startTestApp(t, { dataDir, webDir, provider, syncService: createFakeSync().service });

  for (const [method, target] of [['GET', '/api/unknown'], ['POST', '/api/unknown'], ['GET', '/api'], ['GET', '/api/health/extra']]) {
    const res = await fetch(`${baseUrl}${target}`, { method });
    assert.equal(res.status, 404, `${method} ${target}`);
    const json = await res.json();
    assert.equal(json.ok, false);
    assert.equal(json.error.code, 'NOT_FOUND');
  }

  for (const [method, target, allow] of [
    ['POST', '/api/search', 'GET'],
    ['DELETE', '/api/catalog/home', 'GET'],
    ['PUT', '/api/health', 'GET'],
    ['POST', '/api/series/1', 'GET'],
    ['POST', '/api/series/1/play', 'GET'],
  ]) {
    const res = await fetch(`${baseUrl}${target}`, { method });
    assert.equal(res.status, 405, `${method} ${target}`);
    assert.equal(res.headers.get('allow'), allow);
    const json = await res.json();
    assert.equal(json.ok, false);
    assert.equal(json.error.code, 'UNSUPPORTED');
  }
});

test('/api/sync* 挂载：透传 method/path/query/headers/body 与响应状态/信封/受限 headers', async (t) => {
  const { service: syncService, state } = createFakeSync({
    handle: async (request) => {
      if (request.path === '/health') return { status: 200, body: ok({ service: 'fake-sync' }) };
      if (request.path === '/push') {
        return {
          status: 201,
          body: ok({ results: [], cursor: 7 }),
          headers: {
            'X-Sync-Test': 'yes',
            'Content-Type': 'text/plain',
            'Cache-Control': 'evil',
            'Bad Header': 'x',
            'X-Content-Type-Options': 'off',
          },
        };
      }
      return {
        status: 404,
        body: fail('NOT_FOUND', '未知同步端点', { retryable: false }),
      };
    },
  });
  const { provider } = createFakeProvider();
  const { app, baseUrl } = await startTestApp(t, { dataDir, webDir, provider, syncService, logger: () => {} });

  // GET /api/sync/health：验证子路径、query、小写 headers（含 Authorization/Cookie）与 body=undefined。
  const health = await rawRequest(baseUrl, {
    path: '/api/sync/health?x=1',
    headers: { Authorization: 'Bearer sync-token', Cookie: 'sid=abc', 'X-Custom': 'Value' },
  });
  assert.equal(health.status, 200);
  assert.deepEqual(health.json, { ok: true, data: { service: 'fake-sync' } });
  assert.ok(health.headers['x-request-id']);
  assert.equal(state.calls.length, 1);
  const first = state.calls[0];
  assert.equal(first.method, 'GET');
  assert.equal(first.path, '/health');
  assert.deepEqual(first.query, { x: '1' });
  assert.equal(first.headers.authorization, 'Bearer sync-token');
  assert.equal(first.headers.cookie, 'sid=abc');
  assert.equal(first.headers['x-custom'], 'Value');
  assert.equal(first.body, undefined);
  assert.ok(!('Authorization' in first.headers), 'headers 必须全部为小写键');

  // POST /api/sync/push：JSON body 解析透传，响应状态/headers 透传但保护头不被覆盖。
  const payload = { protocolVersion: '1.0', deviceId: 'd1', ops: [] };
  const push = await rawRequest(baseUrl, {
    method: 'POST',
    path: '/api/sync/push?since=5&limit=10',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(push.status, 201);
  assert.deepEqual(push.json, { ok: true, data: { results: [], cursor: 7 } });
  assert.equal(push.headers['x-sync-test'], 'yes');
  assert.match(push.headers['content-type'], /^application\/json/);
  assert.equal(push.headers['cache-control'], 'no-store');
  assert.equal(push.headers['x-content-type-options'], 'nosniff');
  assert.equal(push.headers['bad header'], undefined);
  const second = state.calls[1];
  assert.equal(second.method, 'POST');
  assert.equal(second.path, '/push');
  assert.deepEqual(second.query, { since: '5', limit: '10' });
  assert.deepEqual(second.body, payload);
  assert.match(second.headers['content-type'], /^application\/json/);

  // 根路径 /api/sync → path '/'；/api/sync/devices/revoke → 子路径原样传递。
  const root = await rawRequest(baseUrl, { method: 'POST', path: '/api/sync', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(root.status, 404);
  assert.equal(root.json.error.code, 'NOT_FOUND');
  assert.equal(state.calls[2].path, '/');
  const revoke = await rawRequest(baseUrl, { method: 'POST', path: '/api/sync/devices/revoke', headers: { 'Content-Type': 'application/json' }, body: '{"deviceId":"d1"}' });
  assert.equal(revoke.status, 404);
  assert.equal(state.calls[3].path, '/devices/revoke');

  await app.close();
  assert.equal(state.closeCount, 1, 'close() 应关闭同步服务一次');
  await app.close();
  assert.equal(state.closeCount, 1, '重复 close() 幂等');
});

test('/api/sync：非法 JSON 400、超 1 MiB 413、sync 抛异常 500 且不泄露堆栈/签名 URL', async (t) => {
  const records = [];
  const { service: syncService, state } = createFakeSync({
    handle: async (request) => {
      if (request.path === '/boom') throw new Error('sync exploded at https://sync.example/?token=SECRET_SYNC');
      return { status: 200, body: ok({ echo: true }) };
    },
  });
  const { provider } = createFakeProvider();
  const { baseUrl } = await startTestApp(t, {
    dataDir, webDir, provider, syncService, logger: (record) => records.push(record),
  });

  const badJson = await fetch(`${baseUrl}/api/sync/push`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad json',
  });
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error.code, 'VALIDATION_ERROR');
  assert.equal(state.calls.length, 0, '非法 JSON 不应进入同步服务');

  const tooLarge = await fetch(`${baseUrl}/api/sync/push`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: `{"x":"${'a'.repeat(1024 * 1024 + 64)}"}`,
  });
  assert.equal(tooLarge.status, 413);
  const tooLargeJson = await tooLarge.json();
  assert.equal(tooLargeJson.ok, false);
  assert.equal(tooLargeJson.error.code, 'VALIDATION_ERROR');
  assert.match(tooLargeJson.error.message, /过大/);
  assert.equal(state.calls.length, 0, '超限请求体不应进入同步服务');

  const escaped = await fetch(`${baseUrl}/api/sync/boom`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(escaped.status, 500);
  const text = await escaped.text();
  assert.ok(!text.includes('SECRET_SYNC'), '响应不得包含内部 URL 或令牌');
  assert.ok(!/stack/i.test(text));
  const json = JSON.parse(text);
  assert.equal(json.ok, false);
  assert.equal(json.error.code, 'INTERNAL');
  assert.equal(json.error.message, '同步服务内部错误');

  await delay(20);
  const syncLog = records.find(record => record.msg === 'sync handler threw');
  assert.ok(syncLog, '应记录同步服务异常日志');
  assert.equal(syncLog.code, 'INTERNAL');
  assert.ok(!JSON.stringify(records).includes('SECRET_SYNC'), '日志不得包含带令牌的 URL');
  assert.ok(!JSON.stringify(records).includes('"stack"'));
});

test('静态托管：index/资源缓存头、Content-Type、CSP 与安全响应头、HEAD', async (t) => {
  const { provider } = createFakeProvider();
  const { baseUrl } = await startTestApp(t, { dataDir, webDir, provider, syncService: createFakeSync().service });

  const root = await fetch(`${baseUrl}/`, { headers: { Accept: 'text/html' } });
  assert.equal(root.status, 200);
  assert.equal(root.headers.get('cache-control'), 'no-cache');
  assert.equal(root.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(root.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(root.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(root.headers.get('x-frame-options'), 'DENY');
  assert.ok((root.headers.get('content-security-policy') || '').includes("frame-ancestors 'none'"));
  assert.ok(root.headers.get('permissions-policy'));
  assert.ok(root.headers.get('x-request-id'));
  assert.ok((await root.text()).includes(HOME_MARKER));

  const asset = await fetch(`${baseUrl}/assets/app-abc12345.js`);
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(asset.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.ok((await asset.text()).includes(ASSET_MARKER));

  const head = await fetch(`${baseUrl}/assets/app-abc12345.js`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(`console.log('${ASSET_MARKER}');\n`)));
  assert.equal(await head.text(), '');

  const manifest = await fetch(`${baseUrl}/manifest.webmanifest`);
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers.get('content-type'), 'application/manifest+json; charset=utf-8');
  assert.equal(manifest.headers.get('cache-control'), 'no-cache');

  // SPA 回退：非 /api 的 GET 且 Accept 含 text/html → index.html；否则 404。
  const route = await fetch(`${baseUrl}/series/123456`, { headers: { Accept: 'text/html,application/xhtml+xml' } });
  assert.equal(route.status, 200);
  assert.equal(route.headers.get('cache-control'), 'no-cache');
  assert.ok((await route.text()).includes(HOME_MARKER));

  const apiLike = await fetch(`${baseUrl}/series/123456`, { headers: { Accept: '*/*' } });
  assert.equal(apiLike.status, 404);
  assert.match(apiLike.headers.get('content-type'), /^text\/plain/);
  assert.equal(await apiLike.text(), 'Not Found');

  const deepRoute = await fetch(`${baseUrl}/watch/123/456?x=1`, { headers: { Accept: 'text/html' } });
  assert.equal(deepRoute.status, 200);
  assert.ok((await deepRoute.text()).includes(HOME_MARKER));
});

test('静态托管安全：路径穿越、编码穿越、NUL、点文件、符号链接逃逸均被拒绝', async (t) => {
  const { provider } = createFakeProvider();
  const { baseUrl } = await startTestApp(t, { dataDir, webDir, provider, syncService: createFakeSync().service });

  const forbiddenPaths = [
    '/../package.json',
    '/%2e%2e/package.json',
    '/%2e%2e/%2e%2e/package.json',
    '/assets/..%2f..%2fpackage.json',
    '/..%2f..%2fpackage.json',
    '/assets/%2e%2e/%2e%2e/package.json',
    '/index.html%00.js',
    '/%00',
    '/.env',
  ];
  for (const rawPath of forbiddenPaths) {
    const res = await rawRequest(baseUrl, { path: rawPath, headers: { Accept: '*/*' } });
    assert.ok(res.status === 403 || res.status === 404, `${rawPath} 应被拒绝，实际 ${res.status}`);
    assert.ok(!res.text.includes('hongguo-downloader'), `${rawPath} 不应返回仓库 package.json`);
    assert.ok(!res.text.includes('devDependencies'), `${rawPath} 不应返回仓库文件`);
    assert.ok(!res.text.includes(DOTFILE_SECRET), `${rawPath} 不应返回点文件`);
  }

  // 点文件即使带 text/html 也不能被 SPA 回退或直接读取。
  const dotfileHtml = await rawRequest(baseUrl, { path: '/.env', headers: { Accept: 'text/html' } });
  assert.equal(dotfileHtml.status, 403);
  assert.ok(!dotfileHtml.text.includes(DOTFILE_SECRET));
  assert.ok(!dotfileHtml.text.includes(HOME_MARKER));

  const dotGit = await rawRequest(baseUrl, { path: '/.git/config', headers: { Accept: '*/*' } });
  assert.equal(dotGit.status, 403);

  // fetch 会规范化 `..`，最终仍是 404 且不返回文件内容。
  const normalized = await fetch(`${baseUrl}/../package.json`);
  assert.ok(normalized.status === 403 || normalized.status === 404);
  assert.ok(!(await normalized.text()).includes('hongguo-downloader'));

  const packageJson = await rawRequest(baseUrl, { path: '/package.json', headers: { Accept: '*/*' } });
  assert.equal(packageJson.status, 404);

  if (fixture.symlinkCreated) {
    const link = await rawRequest(baseUrl, { path: '/escape-link.txt', headers: { Accept: '*/*' } });
    assert.equal(link.status, 403, '指向 webDir 之外的符号链接必须被拒绝');
    assert.ok(!link.text.includes('OUTSIDE_SECRET'));
  }
});

test('静态托管：webDir 缺少 index.html 时 / 返回 503 提示 build:web，/api 不受影响', async (t) => {
  const { provider } = createFakeProvider();
  const { baseUrl } = await startTestApp(t, { dataDir, webDir: emptyWebDir, provider, syncService: createFakeSync().service });

  const root = await fetch(`${baseUrl}/`, { headers: { Accept: 'text/html' } });
  assert.equal(root.status, 503);
  assert.match(root.headers.get('content-type'), /^text\/plain/);
  assert.equal(root.headers.get('cache-control'), 'no-store');
  const text = await root.text();
  assert.ok(text.includes('npm run build:web'));

  const route = await fetch(`${baseUrl}/some/route`, { headers: { Accept: 'text/html' } });
  assert.equal(route.status, 503);
  assert.ok((await route.text()).includes('npm run build:web'));

  const asset = await fetch(`${baseUrl}/assets/app-abc12345.js`, { headers: { Accept: '*/*' } });
  assert.equal(asset.status, 404);

  const health = await fetch(`${baseUrl}/api/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  const post = await fetch(`${baseUrl}/`, { method: 'POST', headers: { Accept: 'text/html' } });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');
});

test('日志脱敏与结构化字段：不记录 query 值、Authorization、Cookie 或请求头', async (t) => {
  const records = [];
  const { provider } = createFakeProvider({
    search: async () => ok({ items: [], page: 1, pageSize: 20, hasMore: false }),
  });
  const { baseUrl } = await startTestApp(t, {
    dataDir, webDir, provider, syncService: createFakeSync().service, logger: (record) => records.push(record),
  });

  const res = await rawRequest(baseUrl, {
    path: '/api/search?q=hiddenqueryword&token=supersecrettoken&api_key=keysecret',
    headers: {
      Authorization: 'Bearer authsecret',
      Cookie: 'sid=cookiesecret',
      'X-Api-Key': 'headersecret',
    },
  });
  assert.equal(res.status, 200);
  await delay(30);

  const requestLog = records.find(record => record.msg === 'request' && record.pathname === '/api/search');
  assert.ok(requestLog, '应输出请求日志');
  assert.equal(requestLog.level, 'info');
  assert.equal(requestLog.method, 'GET');
  assert.equal(requestLog.pathname, '/api/search');
  assert.equal(requestLog.status, 200);
  assert.equal(requestLog.requestId, res.headers['x-request-id']);
  assert.equal(typeof requestLog.durationMs, 'number');
  assert.ok(requestLog.durationMs >= 0);
  assert.equal(requestLog.query, undefined, '日志不得包含 query 对象');
  assert.equal(requestLog.headers, undefined, '日志不得包含请求头');
  assert.ok(!Number.isNaN(Date.parse(requestLog.time)), 'time 应为 ISO 时间戳');

  const serialized = JSON.stringify(records);
  for (const secret of ['hiddenqueryword', 'supersecrettoken', 'keysecret', 'authsecret', 'cookiesecret', 'headersecret']) {
    assert.ok(!serialized.includes(secret), `日志不得包含敏感值 ${secret}`);
  }
});

test('请求超时：provider 挂起时按 requestTimeoutMs 返回 504 TIMEOUT 信封', async (t) => {
  const { provider } = createFakeProvider({ search: () => new Promise(() => {}) });
  const { baseUrl } = await startTestApp(t, {
    dataDir, webDir, provider, syncService: createFakeSync().service, requestTimeoutMs: 120, logger: () => {},
  });
  const startedAt = Date.now();
  const res = await fetch(`${baseUrl}/api/search?q=slow`);
  assert.equal(res.status, 504);
  const json = await res.json();
  assert.equal(json.ok, false);
  assert.equal(json.error.code, 'TIMEOUT');
  assert.ok(Date.now() - startedAt < 4000, '超时应及时返回');
});
