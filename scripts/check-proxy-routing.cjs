// Offline proxy routing checks: real main-process handlers, isolated env, no network/app data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const source = path.resolve(__dirname, '../main.js'), req = createRequire(source);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-proxy-'));
const target = 'https://www.baidu.com';
const system = { proxy_enabled: true, proxy_mode: 'system' };
const custom = { proxy_enabled: true, proxy_mode: 'custom', proxy_host: '127.0.0.1', proxy_port: 19192 };
let failures = 0;
function realResolver(env) {
  const module = { exports: {} };
  const code = fs.readFileSync(req.resolve('axios/unsafe/helpers/proxyFromEnv.js'), 'utf8')
    .replace(/^export function /gm, 'function ');
  vm.runInNewContext(`${code}\nmodule.exports = { getProxyForUrl };`, { module, exports: module.exports, process: { env }, URL });
  return module.exports.getProxyForUrl;
}
function load(env, initialSettings = { root }) {
  const handlers = {}, proxyCalls = [], requests = [], requestInterceptors = [], app = new EventEmitter();
  let saved = structuredClone(initialSettings);
  const store = {
    getSettings: () => structuredClone(saved),
    saveSettings: next => { saved = structuredClone(next); },
  };
  Object.assign(app, { getVersion: () => 'test', getPath: () => root, commandLine: { appendSwitch() {} }, requestSingleInstanceLock: () => true, whenReady: () => ({ then() {} }) });
  const electron = { app, ipcMain: { handle: (name, fn) => handlers[name] = fn }, protocol: { registerSchemesAsPrivileged() {} }, session: { defaultSession: { setProxy: async config => proxyCalls.push(config) } } };
  const axiosMock = {
    get: async (url, options) => { requests.push({ url, options }); return { status: 200 }; },
    interceptors: { request: { use: fn => { requestInterceptors.push(fn); } } },
  };
  const context = vm.createContext({ require: name => name === 'electron' ? electron : name === './src/store' ? store : name === 'axios' ? axiosMock : req(name), __dirname: path.dirname(source), process: { ...process, env: { ...env } }, console: { log() {}, warn() {}, error() {} }, Buffer, URL, Response, Request, Headers, AbortController, setTimeout, clearTimeout });
  vm.runInContext(fs.readFileSync(source, 'utf8'), context, { filename: source });
  require('./fixtures/trusted-ipc.cjs')(context, handlers);
  const runRequest = config => requestInterceptors.reduce((chain, fn) => chain.then(fn), Promise.resolve(config));
  return { context, handlers, proxyCalls, requests, requestInterceptors, runRequest, session: electron.session.defaultSession, store, saved: () => structuredClone(saved) };
}
async function check(name, run) {
  try { await run(); console.log('PASS ' + name); }
  catch (error) { failures++; console.error('FAIL ' + name + ': ' + error.message); }
}
(async () => {
  await check('system draft tests startup route without changing the active proxy', async () => {
    const env = { HTTPS_PROXY: 'http://startup:19191' }, h = load(env);
    for (const active of [custom, { proxy_enabled: false }]) {
      await h.context.applyProxySettings(active);
      const before = { ...h.context.process.env }, sessions = h.proxyCalls.length;
      const result = await h.handlers['test-proxy']({}, system);
      assert.equal(h.requests.at(-1).options.proxy?.host, 'startup');
      assert.equal(result.via, 'http://startup:19191/');
      assert.deepEqual({ ...h.context.process.env }, before);
      assert.equal(h.proxyCalls.length, sessions);
    }
  });
  await check('snapshot routing matches axios built-in proxy resolver for protocol, priority and bypass', () => {
    const cases = [
      [{}, target],
      [{ HTTP_PROXY: 'http://http-only:80' }, target],
      [{ HTTPS_PROXY: 'http://upper:80', https_proxy: 'http://lower:81' }, target],
      [{ HTTPS_PROXY: 'http://upper:80', https_proxy: '' }, target],
      [{ ALL_PROXY: 'http://upper:80', all_proxy: 'http://lower:81' }, target],
      [{ HTTPS_PROXY: 'proxy.test:443' }, target],
      ...['*', '.baidu.com', '*.baidu.com', 'www.baidu.com:443', 'www.baidu.com:80', 'BAIDU.com, WWW.BAIDU.COM', '', 'other.test'].map(NO_PROXY => [{ HTTPS_PROXY: 'http://proxy:80', NO_PROXY }, target]),
      [{ HTTPS_PROXY: 'http://proxy:80', NO_PROXY: '*', no_proxy: 'other.test' }, target],
      [{ HTTPS_PROXY: 'http://proxy:80', NO_PROXY: '*', no_proxy: '' }, target],
      [{ HTTP_PROXY: 'proxy:80', HTTPS_PROXY: 'other:443' }, 'http://example.test'],
      [{ ALL_PROXY: 'proxy:80', NO_PROXY: '[::1]:443' }, 'https://[::1]/'],
      [{ ALL_PROXY: 'proxy:80', NO_PROXY: '[::1]:80' }, 'https://[::1]/'],
      [{ ALL_PROXY: 'proxy:80', NO_PROXY: 'example.test:21' }, 'ftp://example.test'],
      [{ ALL_PROXY: 'proxy:80', NO_PROXY: 'example.test:70' }, 'gopher://example.test'],
      [{ ALL_PROXY: 'proxy:80', NO_PROXY: 'example.test:80' }, 'ws://example.test'],
      [{ ALL_PROXY: 'proxy:80', NO_PROXY: 'example.test:443' }, 'wss://example.test'],
      [{ ALL_PROXY: 'proxy:80' }, 'not a URL'],
    ];
    for (const [env, url] of cases) {
      const h = load(env);
      assert.equal(h.context.snapshotProxyUrl(url) || '', realResolver(env)(url), `${url} ${JSON.stringify(env)}`);
    }
  });
  await check('test reports actual direct or proxy route, including HTTP-only and NO_PROXY', async () => {
    for (const env of [{}, { HTTP_PROXY: 'http://http-only:80' }, { HTTPS_PROXY: 'http://proxy:80', NO_PROXY: '*' }, { HTTPS_PROXY: 'http://upper:80', https_proxy: 'http://lower:81' }]) {
      const h = load(env), result = await h.handlers['test-proxy']({}, system), expected = realResolver(env)(target);
      assert.equal(h.requests[0].url, target);
      if (expected) {
        assert.equal(h.requests[0].options.proxy.host, new URL(expected).hostname);
        assert.equal(result.via, new URL(expected).toString());
      } else {
        assert.equal(h.requests[0].options.proxy, false);
        assert.equal(result.via, '(直连)');
      }
    }
  });
  await check('invalid custom proxy is rejected before saving and does not change the active proxy', async () => {
    const h = load({}, { root });
    const before = h.saved(), sessions = h.proxyCalls.length;
    for (const [proxy_host, proxy_port] of [['ftp://127.0.0.1', '21'], ['socks5://127.0.0.1', '1080'], ['socks4://127.0.0.1', '1080']]) {
      const draft = { proxy_enabled: true, proxy_mode: 'custom', proxy_host, proxy_port };
      const result = await h.handlers['save-settings']({}, draft);
      assert.equal(result.success, false);
      assert.match(result.error, /HTTP/);
      assert.deepEqual(h.saved(), before, 'bad proxy must not be persisted');
      assert.equal(h.proxyCalls.length, sessions, 'bad proxy must not be applied');
      const tested = await h.handlers['test-proxy']({}, draft);
      assert.equal(tested.success, false, 'SOCKS/FTP draft must not be tested as HTTP proxy');
      assert.match(tested.error, /HTTP/);
      assert.equal(h.requests.length, 0, 'unsupported proxy draft must fail before network request');
    }
  });
  await check('persisted SOCKS proxy falls back to direct at startup without rewriting settings', async () => {
    const initial = { root, proxy_enabled: true, proxy_mode: 'custom', proxy_host: 'socks5://127.0.0.1', proxy_port: '1080' };
    const h = load({}, initial);
    const result = await h.context.applyProxyForStartup(h.context.getCurrentSettings());
    assert.equal(result.fallback, true);
    assert.match(result.reason, /HTTP/);
    assert.equal(h.proxyCalls.at(-1).mode, 'direct');
    assert.deepEqual(h.saved(), initial);
  });
  await check('custom proxy with special characters sends identical decoded credentials for test and business requests', async () => {
    const h = load({});
    assert.equal(h.requestInterceptors.length, 1, 'main must register one axios request interceptor');
    const settings = { proxy_enabled: true, proxy_mode: 'custom', proxy_host: '127.0.0.1', proxy_port: '19192', proxy_username: 'user@name', proxy_password: 'p%ss:字' };
    await h.context.applyProxySettings(settings);
    const tested = await h.handlers['test-proxy']({}, settings);
    assert.equal(tested.success, true);
    const expectedProxy = { protocol: 'http', host: '127.0.0.1', port: 19192, auth: { username: 'user@name', password: 'p%ss:字' } };
    const plain = value => JSON.parse(JSON.stringify(value));
    assert.deepEqual(plain(h.requests.at(-1).options.proxy), expectedProxy, 'test route uses decoded credentials');
    const business = await h.runRequest({ url: 'https://hongguo.test/api' });
    assert.deepEqual(plain(business.proxy), expectedProxy, 'business route must use the same decoded credentials');
    const explicitBypass = await h.runRequest({ url: 'https://hongguo.test/dns', proxy: false });
    assert.equal(explicitBypass.proxy, false, 'explicit proxy:false must be respected');
    const nonHttp = await h.runRequest({ url: 'file:///tmp/local' });
    assert.equal(nonHttp.proxy, undefined, 'non-http targets must not be proxied');

    await h.context.applyProxySettings({ proxy_enabled: false });
    const direct = await h.runRequest({ url: 'https://hongguo.test/api' });
    assert.equal(direct.proxy, undefined, 'direct mode leaves axios config untouched');
  });
  await check('real axios wire Proxy-Authorization matches original special characters on loopback proxy', async () => {
    const http = require('node:http');
    const realAxios = req('axios');
    const seenHeaders = [];
    const server = http.createServer((request, response) => {
      seenHeaders.push(request.headers['proxy-authorization']);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"ok":true}');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const port = server.address().port;
      const settings = { proxy_enabled: true, proxy_mode: 'custom', proxy_host: '127.0.0.1', proxy_port: String(port), proxy_username: 'user@name', proxy_password: 'p%ss:字' };
      const h = load({}, settings);
      await h.context.applyProxySettings(h.saved());
      await h.handlers['test-proxy']({}, h.saved());
      const testProxyOption = h.requests.at(-1).options.proxy;
      const businessConfig = await h.runRequest({ url: 'http://hongguo-loopback.invalid/api' });
      await realAxios.get(businessConfig.url, { proxy: businessConfig.proxy, timeout: 3000, maxRedirects: 0 });
      await realAxios.get('http://hongguo-loopback.invalid/test-route', { proxy: testProxyOption, timeout: 3000, maxRedirects: 0 });
      const expected = `Basic ${Buffer.from('user@name:p%ss:字').toString('base64')}`;
      assert.deepEqual(seenHeaders, [expected, expected], 'test and business wire credentials must equal decoded original characters');
    } finally {
      await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
    }
  });
  await check('a valid custom proxy is applied and saved', async () => {
    const h = load({}, { root });
    const result = await h.handlers['save-settings']({}, { proxy_enabled: true, proxy_mode: 'custom', proxy_host: '127.0.0.1', proxy_port: '19192' });
    assert.equal(result.success, true, result.error);
    assert.equal(h.saved().proxy_enabled, true);
    assert.equal(h.proxyCalls.at(-1).mode, 'fixed_servers');
  });
  await check('a persisted invalid proxy starts in direct mode without rewriting settings', async () => {
    const h = load({}, { root, proxy_enabled: true, proxy_mode: 'custom', proxy_host: 'ftp://127.0.0.1', proxy_port: '21' });
    const before = h.saved();
    const result = await h.context.applyProxyForStartup(h.context.getCurrentSettings());
    assert.equal(result.fallback, true);
    assert.equal(h.proxyCalls.at(-1).mode, 'direct');
    assert.deepEqual(h.saved(), before, 'startup fallback must not rewrite the bad configuration');
  });

  await check('concurrent saves preserve the later auto-delete choice', async () => {
    const h = load({}, { root, proxy_enabled: false, auto_delete_watched: true });
    let release;
    h.session.setProxy = async config => {
      if (config.mode === 'fixed_servers') await new Promise(resolve => { release = resolve; });
    };
    const first = h.handlers['save-settings']({}, custom);
    for (let i = 0; i < 20 && !release; i++) await Promise.resolve();
    assert.equal(typeof release, 'function');
    const second = h.handlers['save-settings']({}, { auto_delete_watched: false });
    for (let i = 0; i < 30; i++) await Promise.resolve();
    release();
    const results = await Promise.all([first, second]);
    assert(results.every(result => result.success));
    assert.equal(h.saved().auto_delete_watched, false, 'an older save must not restore auto-delete');
    assert.equal(h.saved().proxy_enabled, true);
  });

  await check('a timed-out proxy cannot overwrite a completed direct fallback', async () => {
    const h = load({});
    let release, held = false;
    h.session.setProxy = async config => {
      if (config.mode === 'fixed_servers' && !held) {
        held = true;
        await new Promise(resolve => { release = resolve; });
      }
      h.proxyCalls.push(config);
    };
    await assert.rejects(h.context.applyProxyWithTimeout(custom, 5), /超时/);
    await h.context.applyProxySettings({ proxy_enabled: false });
    release();
    for (let i = 0; i < 40; i++) await Promise.resolve();
    assert.equal(h.context.process.env.HTTPS_PROXY, undefined, 'late custom work must not restore the environment proxy');
    assert.equal(h.proxyCalls.at(-1).mode, 'direct', 'late native completion must restore the current route');
  });

  await check('startup fallback pauses automatic update network requests', async () => {
    const h = load({});
    vm.runInContext('proxyStartupFallback = true', h.context);
    const result = await h.handlers['check-app-update']({});
    assert.equal(result.enabled, false);
    assert.equal(h.requests.length, 0, 'no automatic external request before the proxy is repaired');
  });

  await check('a hung native proxy save times out and releases the save queue', async () => {
    const h = load({}, { root, proxy_enabled: false });
    const apply = h.context.applyProxyWithTimeout;
    h.context.applyProxyWithTimeout = settings => apply(settings, 5);
    h.session.setProxy = async config => {
      if (config.mode === 'fixed_servers') return new Promise(() => {});
      h.proxyCalls.push(config);
    };
    let timer;
    try {
      const result = await Promise.race([h.handlers['save-settings']({}, custom),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('proxy save left the queue blocked')), 150); })]);
      assert.equal(result.success, false);
      assert.match(result.error, /超时/);
      assert.equal(h.saved().proxy_enabled, false);
      assert.equal((await h.handlers['save-settings']({}, { auto_delete_watched: false })).success, true);
    } finally { clearTimeout(timer); }
  });

  await check('custom overrides bypass, direct disables proxies, system restores exact env and Chromium system mode', async () => {
    const env = { HTTPS_PROXY: 'http://upper:80', https_proxy: '', HTTP_PROXY: '', NO_PROXY: '*', no_proxy: '' }, h = load(env);
    const route = realResolver(h.context.process.env);
    await h.context.applyProxySettings(custom);
    assert.equal(route(target), 'http://127.0.0.1:19192');
    assert.equal(h.context.process.env.NO_PROXY, undefined);
    assert.equal(h.context.process.env.no_proxy, undefined);
    await h.context.applyProxySettings({ proxy_enabled: true, proxy_mode: 'direct' });
    assert.equal(route(target), '');
    await h.context.applyProxySettings(system);
    assert.deepEqual({ ...h.context.process.env }, env);
    assert.equal(h.proxyCalls.at(-1).mode, 'system');
    assert.equal(route(target), '');
  });
  assert.equal(failures, 0, `${failures} proxy routing regressions`);
})().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => fs.rmSync(root, { recursive: true, force: true }));
