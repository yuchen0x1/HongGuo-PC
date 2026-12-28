// Electron 适配器测试：静态映射与 preload.js 真实方法校验、参数适配、旧返回形状/异常归一化、
// 取消语义、事件订阅与退订、createElectronServices / createElectronServicesFromWindow 与能力快照。
// 注意：本测试只静态读取 preload.js 文本，不加载/执行 preload.js。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  ELECTRON_EVENT_SOURCES,
  ELECTRON_SERVICE_ALTERNATES,
  ELECTRON_SERVICE_MAPPING,
  createElectronBridge,
  createElectronServices,
  createElectronServicesFromWindow,
  mapLegacyErrorCode,
  normalizeElectronResult,
  sanitizeLegacyMessage,
  sanitizeThrownMessage,
} from '../../platform/electron/index.mjs';
import { SERVICE_DOMAINS, SERVICE_METHODS } from '../../platform/contracts/services.mjs';

const PRELOAD_URL = new URL('../../../preload.js', import.meta.url);

function parsePreloadMethods() {
  const text = fs.readFileSync(PRELOAD_URL, 'utf8');
  const marker = "exposeInMainWorld('electronAPI', {";
  const start = text.indexOf(marker);
  assert.ok(start >= 0, 'preload.js 必须暴露 electronAPI');
  const body = text.slice(start + marker.length);
  return [...body.matchAll(/^ {2}([A-Za-z_$][\w$]*)\s*:/gm)].map(match => match[1]);
}

const REAL_METHODS = parsePreloadMethods();

// 每个 electronAPI 方法默认返回 { success: true, data: { args } }；on* 订阅器默认返回 no-op 退订函数。
function createFakeElectronAPI(overrides = {}) {
  const calls = [];
  const api = {};
  for (const name of REAL_METHODS) {
    if (name.startsWith('on')) {
      api[name] = (...args) => {
        calls.push({ name, args });
        return Object.prototype.hasOwnProperty.call(overrides, name) ? overrides[name](...args) : () => {};
      };
    } else {
      api[name] = (...args) => {
        calls.push({ name, args });
        if (Object.prototype.hasOwnProperty.call(overrides, name)) return overrides[name](...args);
        return Promise.resolve({ success: true, data: { args } });
      };
    }
  }
  return { api, calls };
}

function spySignal() {
  const controller = new AbortController();
  const real = controller.signal;
  let added = 0;
  let removed = 0;
  const signal = {
    get aborted() { return real.aborted; },
    addEventListener(type, handler, options) {
      if (type === 'abort') added += 1;
      real.addEventListener(type, handler, options);
    },
    removeEventListener(type, handler, options) {
      if (type === 'abort') removed += 1;
      real.removeEventListener(type, handler, options);
    },
  };
  return { controller, signal, counts: () => ({ added, removed }) };
}

const SAMPLE_PAYLOADS = {
  'catalog.series': { seriesId: 's1', vid: 'v1' },
  'catalog.episodes': { seriesId: 's1' },
  'search.query': { keyword: '三体' },
  'playback.saveProgress': { seriesId: 's1', vidIndex: 2, currentTime: 30 },
  'downloads.start': { seriesId: 's1', vidIndex: 1, quality: '720p' },
  'downloads.pause': { taskId: 't1' },
  'downloads.resume': { taskId: 't1' },
  'downloads.remove': { taskId: 't1' },
  'settings.update': { theme: 'dark' },
  'system.openExternal': { url: 'https://example.com/release' },
  'system.openFolder': { taskId: 't1' },
};

test('preload.js 静态解析：147 个真实 electronAPI 方法/订阅器', () => {
  assert.equal(REAL_METHODS.length, 147);
  assert.equal(new Set(REAL_METHODS).size, 147);
  assert.ok(REAL_METHODS.includes('getSettings'));
  assert.ok(REAL_METHODS.includes('onDownloadProgress'));
});

test('ELECTRON_SERVICE_MAPPING 与 SERVICE_METHODS 一致，引用的 electronAPI 方法均真实存在于 preload.js', () => {
  assert.deepEqual(Object.keys(ELECTRON_SERVICE_MAPPING).sort(), [...SERVICE_METHODS].sort());
  assert.ok(Object.isFrozen(ELECTRON_SERVICE_MAPPING));
  const referenced = new Set();
  for (const [method, target] of Object.entries(ELECTRON_SERVICE_MAPPING)) {
    if (target === null) continue;
    assert.equal(typeof target, 'string', method);
    assert.ok(REAL_METHODS.includes(target), `${method} -> ${target} 不在 preload.js`);
    referenced.add(target);
  }
  assert.ok(Object.isFrozen(ELECTRON_SERVICE_ALTERNATES));
  for (const [method, targets] of Object.entries(ELECTRON_SERVICE_ALTERNATES)) {
    assert.ok(Object.prototype.hasOwnProperty.call(ELECTRON_SERVICE_MAPPING, method), `备用映射指向未知服务方法: ${method}`);
    assert.ok(Array.isArray(targets));
    for (const target of targets) {
      assert.ok(REAL_METHODS.includes(target), `${method} 备用 ${target} 不在 preload.js`);
      referenced.add(target);
    }
  }
  assert.ok(Object.isFrozen(ELECTRON_EVENT_SOURCES));
  for (const [event, source] of Object.entries(ELECTRON_EVENT_SOURCES)) {
    assert.equal(typeof source, 'string', event);
    assert.ok(source.startsWith('on'), `${source} 应为订阅器`);
    assert.ok(REAL_METHODS.includes(source), `事件 ${event} -> ${source} 不在 preload.js`);
    referenced.add(source);
  }
  assert.ok(referenced.size > 20);
  // 关键映射
  assert.equal(ELECTRON_SERVICE_MAPPING['catalog.series'], 'getPublicDetails');
  assert.equal(ELECTRON_SERVICE_MAPPING['catalog.episodes'], 'getSeriesEpisodes');
  assert.equal(ELECTRON_SERVICE_MAPPING['search.query'], 'searchSeries');
  assert.equal(ELECTRON_SERVICE_MAPPING['downloads.pause'], 'stopDownload');
  assert.equal(ELECTRON_SERVICE_MAPPING['library.local'], 'getSeriesList');
  assert.equal(ELECTRON_SERVICE_MAPPING['library.favorite'], null);
  assert.equal(ELECTRON_SERVICE_MAPPING['library.follow'], null);
  assert.equal(ELECTRON_SERVICE_MAPPING['sync.status'], null);
  assert.equal(ELECTRON_SERVICE_MAPPING['system.capabilities'], null);
  assert.equal(ELECTRON_SERVICE_MAPPING['system.openFolder'], 'openFolder');
  assert.deepEqual([...ELECTRON_SERVICE_ALTERNATES['system.openFolder']], ['showInFolder']);
  assert.equal(ELECTRON_EVENT_SOURCES['downloads.progress'], 'onDownloadProgress');
});

test('每个已映射服务方法经 createElectronServices 成功返回 ok 信封，每个域至少一个成功路径', async () => {
  const { api, calls } = createFakeElectronAPI();
  const services = createElectronServices(api);
  const domainsWithSuccess = new Set();
  for (const method of SERVICE_METHODS) {
    const mapped = ELECTRON_SERVICE_MAPPING[method];
    const payload = SAMPLE_PAYLOADS[method] || {};
    const before = calls.length;
    const result = await services.invoke(method, payload);
    if (method === 'sync.status') {
      assert.deepEqual(result, { ok: true, data: { available: false, protocol: '1.0', reason: 'P10_NOT_WIRED' } });
      assert.equal(calls.length, before, 'sync.status 不应调用 electronAPI');
      continue;
    }
    if (method === 'system.capabilities') {
      assert.equal(result.ok, true);
      assert.equal(result.data.platform, 'electron');
      assert.equal(calls.length, before);
      continue;
    }
    if (mapped === null) {
      assert.equal(result.ok, false, method);
      assert.equal(result.error.code, 'UNSUPPORTED', method);
      assert.equal(result.error.details.method, method);
      assert.equal(calls.length, before, `${method} 不应调用 electronAPI`);
      continue;
    }
    assert.equal(result.ok, true, `${method}: ${JSON.stringify(result)}`);
    assert.equal(calls.length, before + 1, method);
    assert.equal(calls.at(-1).name, mapped, method);
    assert.ok(Array.isArray(result.data.args), method);
    domainsWithSuccess.add(method.split('.')[0]);
  }
  const expectedDomains = SERVICE_DOMAINS.filter(domain => domain !== 'sync');
  assert.deepEqual([...domainsWithSuccess].sort(), [...expectedDomains].sort());
});

test('未映射方法与缺失 electronAPI 方法：UNSUPPORTED 且 details.method 正确', async () => {
  const { api, calls } = createFakeElectronAPI();
  const bridge = createElectronBridge(api);
  for (const method of ['library.favorite', 'library.follow', 'sync.status', 'system.capabilities']) {
    const result = await bridge.invoke(method, {});
    assert.equal(result.ok, false, method);
    assert.equal(result.error.code, 'UNSUPPORTED', method);
    assert.equal(result.error.details.method, method);
    assert.equal(result.error.details.reason, 'NO_ELECTRON_MAPPING');
  }
  assert.equal(calls.length, 0);
  const unknown = await bridge.invoke('unknown.method', {});
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, 'UNSUPPORTED');
  assert.equal(unknown.error.details.method, 'unknown.method');
  assert.equal(unknown.error.details.reason, 'UNKNOWN_METHOD');
  const notString = await bridge.invoke(undefined, {});
  assert.equal(notString.error.code, 'UNSUPPORTED');
  assert.equal(notString.error.details.method, 'undefined');

  const partial = createElectronBridge({ getSettings: async () => ({ success: true }) });
  const missing = await partial.invoke('account.status', {});
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, 'UNSUPPORTED');
  assert.equal(missing.error.details.method, 'account.status');
  assert.equal(missing.error.details.electronMethod, 'getAccountStatus');
  assert.equal(missing.error.details.reason, 'ELECTRON_METHOD_MISSING');

  for (const bad of [null, undefined, 'text', 42]) {
    const empty = createElectronBridge(bad);
    const result = await empty.invoke('settings.get', {});
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'UNSUPPORTED');
    assert.equal(result.error.details.method, 'settings.get');
    assert.equal(result.error.details.reason, 'ELECTRON_METHOD_MISSING');
  }
});

test('Electron 参数适配：命名 payload 映射到 preload 的位置参数', async () => {
  const { api, calls } = createFakeElectronAPI();
  const services = createElectronServices(api);
  const lastCall = () => calls.at(-1);

  await services.catalog.series({ seriesId: 's1', vid: 'v2' });
  assert.equal(lastCall().name, 'getPublicDetails');
  assert.deepEqual(lastCall().args, ['s1', 'v2']);

  await services.catalog.series({ series_id: 12345 });
  assert.equal(lastCall().name, 'getPublicDetails');
  assert.equal(lastCall().args[0], '12345');
  assert.equal(lastCall().args[1], undefined);

  await services.catalog.episodes({ seriesId: 's1', options: { force: true } });
  assert.equal(lastCall().name, 'getSeriesEpisodes');
  assert.deepEqual(lastCall().args, ['s1', { force: true }]);

  await services.catalog.episodes({ seriesId: 's1' });
  assert.equal(lastCall().name, 'getSeriesEpisodes');
  assert.deepEqual(lastCall().args, ['s1', undefined]);

  await services.search.query({ keyword: '三体', source: 'hongguo' });
  assert.equal(lastCall().name, 'searchSeries');
  assert.deepEqual(lastCall().args, ['三体', { source: 'hongguo' }]);

  await services.search.query({ q: 'kw' });
  assert.equal(lastCall().name, 'searchSeries');
  assert.equal(lastCall().args[0], 'kw');
  assert.equal(lastCall().args[1], undefined);

  const homePayload = { source: 'hongguo', category: 'hot' };
  await services.catalog.home(homePayload);
  assert.equal(lastCall().name, 'browseList');
  assert.deepEqual(lastCall().args, [homePayload]);

  await services.catalog.browse({ source: 'hongguo', page: 2 });
  assert.equal(lastCall().name, 'browseList');
  assert.deepEqual(lastCall().args, [{ source: 'hongguo', page: 2 }]);

  const preparePayload = { seriesId: 's1', vid: 'v1', quality: 'auto' };
  await services.playback.prepare(preparePayload);
  assert.equal(lastCall().name, 'prepareOnlinePlay');
  assert.equal(lastCall().args[0], preparePayload);

  await services.playback.saveProgress({ seriesId: 's1', vidIndex: 2, currentTime: 12.5, metadata: { m: 1 } });
  assert.equal(lastCall().name, 'savePlaybackPosition');
  assert.deepEqual(lastCall().args, ['s1', 2, 12.5, { m: 1 }]);

  await services.playback.saveProgress({ seriesId: 's1', vid_index: '3', positionSec: '20' });
  assert.equal(lastCall().name, 'savePlaybackPosition');
  assert.deepEqual(lastCall().args, ['s1', 3, 20]);

  await services.playback.history();
  assert.equal(lastCall().name, 'getWatchHistory');
  assert.deepEqual(lastCall().args, []);

  await services.downloads.list();
  assert.equal(lastCall().name, 'getDownloadTasks');
  assert.deepEqual(lastCall().args, []);

  await services.downloads.start({ seriesId: 's1', vidIndex: 3, quality: '720p' });
  assert.equal(lastCall().name, 'downloadSingleEpisode');
  assert.deepEqual(lastCall().args, ['s1', 3, '720p']);

  await services.downloads.start({ seriesId: 's1', vidIndex: 3 });
  assert.equal(lastCall().name, 'downloadSingleEpisode');
  assert.deepEqual(lastCall().args, ['s1', 3]);

  await services.downloads.pause({ taskId: 't1' });
  assert.equal(lastCall().name, 'stopDownload');
  assert.deepEqual(lastCall().args, ['t1']);

  await services.downloads.resume({ id: 't2' });
  assert.equal(lastCall().name, 'retryTask');
  assert.deepEqual(lastCall().args, ['t2']);

  await services.downloads.remove({ taskId: 't3' });
  assert.equal(lastCall().name, 'deleteTask');
  assert.deepEqual(lastCall().args, ['t3']);

  await services.library.local({ downloadedOnly: true });
  assert.equal(lastCall().name, 'getSeriesList');
  assert.deepEqual(lastCall().args, [{ downloadedOnly: true }]);

  await services.library.local();
  assert.equal(lastCall().name, 'getSeriesList');
  assert.deepEqual(lastCall().args, [undefined]);

  await services.library.records();
  assert.equal(lastCall().name, 'getWatchHistory');
  assert.deepEqual(lastCall().args, []);

  await services.account.status();
  assert.equal(lastCall().name, 'getAccountStatus');
  assert.deepEqual(lastCall().args, []);

  await services.account.logout();
  assert.equal(lastCall().name, 'logoutAccount');

  await services.account.officialRecords({ refresh: true });
  assert.equal(lastCall().name, 'getAccountHistory');
  assert.deepEqual(lastCall().args, [{ refresh: true }]);

  await services.settings.get();
  assert.equal(lastCall().name, 'getSettings');

  await services.settings.update({ theme: 'dark' });
  assert.equal(lastCall().name, 'saveSettings');
  assert.deepEqual(lastCall().args, [{ theme: 'dark' }]);

  await services.settings.update({ settings: { locale: 'en-US' } });
  assert.deepEqual(lastCall().args, [{ locale: 'en-US' }]);

  await services.settings.update({ patch: { theme: 'light' } });
  assert.deepEqual(lastCall().args, [{ theme: 'light' }]);

  await services.update.check();
  assert.equal(lastCall().name, 'checkAppUpdate');
  await services.update.download();
  assert.equal(lastCall().name, 'downloadAppUpdate');
  await services.update.install();
  assert.equal(lastCall().name, 'installAppUpdate');

  await services.diagnostics.info();
  assert.equal(lastCall().name, 'getDiagnostics');
  await services.diagnostics.export();
  assert.equal(lastCall().name, 'exportDiagnostics');

  await services.system.openExternal({ url: 'https://example.com/path?x=1' });
  assert.equal(lastCall().name, 'openExternalUrl');
  assert.deepEqual(lastCall().args, ['https://example.com/path?x=1']);

  await services.system.openFolder({ taskId: 't1' });
  assert.equal(lastCall().name, 'openFolder');
  assert.deepEqual(lastCall().args, ['t1']);

  const beforePathCall = calls.length;
  await services.system.openFolder({ path: 'C:/downloads/show' });
  assert.equal(lastCall().name, 'showInFolder');
  assert.deepEqual(lastCall().args, ['C:/downloads/show']);
  assert.equal(calls.slice(beforePathCall).some(call => call.name === 'openFolder'), false);
});

test('Electron 参数校验失败返回 VALIDATION_ERROR 且不调用 electronAPI', async () => {
  const { api, calls } = createFakeElectronAPI();
  const services = createElectronServices(api);
  const cases = [
    ['catalog.series', {}, 'seriesId'],
    ['catalog.series', { vid: 'v' }, 'seriesId'],
    ['catalog.episodes', {}, 'seriesId'],
    ['search.query', {}, 'keyword'],
    ['search.query', { keyword: '   ' }, 'keyword'],
    ['playback.saveProgress', { seriesId: 's1' }, 'vidIndex'],
    ['playback.saveProgress', { seriesId: 's1', vidIndex: 1 }, 'currentTime'],
    ['playback.saveProgress', { seriesId: 's1', vidIndex: -1, currentTime: 1 }, 'vidIndex'],
    ['downloads.start', { seriesId: 's1' }, 'vidIndex'],
    ['downloads.start', { vidIndex: 1 }, 'seriesId'],
    ['downloads.pause', {}, 'taskId'],
    ['downloads.resume', {}, 'taskId'],
    ['downloads.remove', {}, 'taskId'],
    ['system.openExternal', {}, 'url'],
    ['system.openExternal', { url: 'javascript:alert(1)' }, 'url'],
    ['system.openExternal', { url: 'file:///c:/x' }, 'url'],
    ['system.openFolder', {}, 'taskId'],
  ];
  for (const [method, payload, field] of cases) {
    const result = await services.invoke(method, payload);
    assert.equal(result.ok, false, `${method} ${JSON.stringify(payload)}`);
    assert.equal(result.error.code, 'VALIDATION_ERROR', `${method} ${JSON.stringify(payload)}`);
    assert.equal(result.error.details.method, method);
    assert.equal(result.error.details.field, field, `${method} ${JSON.stringify(payload)}`);
  }
  assert.equal(calls.length, 0);

  const bridge = createElectronBridge(api);
  const bad = await bridge.invoke('catalog.home', 'text');
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'VALIDATION_ERROR');
  assert.equal(bad.error.details.field, 'payload');
});

test('旧返回形状归一化：success:true 提取 data 或去 success 包裹；直接值原样 ok', async () => {
  const cases = [
    { method: 'settings.get', electron: 'getSettings', value: { success: true, data: { a: 1 } }, expected: { ok: true, data: { a: 1 } } },
    { method: 'diagnostics.info', electron: 'getDiagnostics', value: { success: true, report: { generatedAt: 'x' } }, expected: { ok: true, data: { report: { generatedAt: 'x' } } } },
    { method: 'playback.history', electron: 'getWatchHistory', value: { success: true, results: [{ id: 1 }] }, expected: { ok: true, data: { results: [{ id: 1 }] } } },
    { method: 'downloads.pause', electron: 'stopDownload', payload: { taskId: 't1' }, value: { success: true }, expected: { ok: true, data: {} } },
    { method: 'downloads.list', electron: 'getDownloadTasks', value: [{ id: 't1' }], expected: { ok: true, data: [{ id: 't1' }] } },
    { method: 'account.status', electron: 'getAccountStatus', value: { signedIn: true }, expected: { ok: true, data: { signedIn: true } } },
    { method: 'catalog.episodes', electron: 'getSeriesEpisodes', payload: { seriesId: 's1' }, value: { success: true, data: { items: [1] }, extra: 'ignored' }, expected: { ok: true, data: { items: [1] } } },
    { method: 'catalog.home', electron: 'browseList', value: null, expected: { ok: true, data: null } },
    { method: 'catalog.browse', electron: 'browseList', value: 'text', expected: { ok: true, data: 'text' } },
  ];
  for (const item of cases) {
    const api = { [item.electron]: async () => item.value };
    const bridge = createElectronBridge(api);
    const result = await bridge.invoke(item.method, item.payload || {});
    assert.deepEqual(result, item.expected, item.method);
  }
});

test('旧失败形状归一化：错误码映射、取消、脱敏（隐藏 URL、去堆栈）', async () => {
  const cases = [
    { method: 'downloads.resume', electron: 'retryTask', payload: { taskId: 't' }, value: { success: false, error: '任务不存在' }, code: 'NOT_FOUND', message: '任务不存在' },
    { method: 'system.openExternal', electron: 'openExternalUrl', payload: { url: 'https://example.com' }, value: { success: false, error: '仅支持打开网页链接' }, code: 'VALIDATION_ERROR', message: '仅支持打开网页链接' },
    { method: 'diagnostics.export', electron: 'exportDiagnostics', value: { success: false, cancelled: true }, code: 'CANCELLED' },
    { method: 'update.download', electron: 'downloadAppUpdate', value: { success: false, error: '更新已取消。' }, code: 'CANCELLED' },
    { method: 'downloads.remove', electron: 'deleteTask', payload: { taskId: 't' }, value: { success: false, error: '任务仍在进行中或已完成' }, code: 'CONFLICT', message: '任务仍在进行中或已完成' },
    { method: 'catalog.browse', electron: 'browseList', value: { success: false, results: [], error: '此来源已关闭，可在设置中重新开启' }, code: 'UNSUPPORTED', message: '此来源已关闭，可在设置中重新开启' },
    { method: 'update.check', electron: 'checkAppUpdate', value: { enabled: false, release: null, error: '请先修复或明确关闭代理。' }, code: 'NETWORK_ERROR', message: '请先修复或明确关闭代理。' },
    { method: 'update.install', electron: 'installAppUpdate', value: { success: false, error: '请先完成更新下载。' }, code: 'CONFLICT', message: '请先完成更新下载。' },
    { method: 'settings.update', electron: 'saveSettings', payload: { theme: 'dark' }, value: { success: false, error: { code: 'RATE_LIMITED', message: 'too many' } }, code: 'RATE_LIMITED', message: 'too many' },
    { method: 'account.logout', electron: 'logoutAccount', value: { success: false, code: 'AUTH_REQUIRED', error: 'need login' }, code: 'AUTH_REQUIRED', message: 'need login' },
    { method: 'account.officialRecords', electron: 'getAccountHistory', value: { success: false }, code: 'INTERNAL' },
    { method: 'downloads.start', electron: 'downloadSingleEpisode', payload: { seriesId: 's', vidIndex: 1 }, value: { success: false, error: '删除失败 https://example.com/x?token=abc\n    at foo (bar.js:1:2)' }, code: 'INTERNAL', message: '删除失败 [链接已隐藏]' },
    { method: 'catalog.series', electron: 'getPublicDetails', payload: { seriesId: 's' }, value: { success: false, error: 'Error: 参数无效\n    at handler (x.js:9:9)' }, code: 'VALIDATION_ERROR', message: '参数无效' },
    { method: 'update.download', electron: 'downloadAppUpdate', value: { success: false, code: 'NOT_A_REAL_CODE', error: '未知错误 https://a.b/c' }, code: 'INTERNAL', message: '未知错误 [链接已隐藏]' },
  ];
  for (const item of cases) {
    const api = { [item.electron]: async () => item.value };
    const bridge = createElectronBridge(api);
    const result = await bridge.invoke(item.method, item.payload || {});
    assert.equal(result.ok, false, item.method);
    assert.equal(result.error.code, item.code, item.method);
    assert.equal(result.error.details.method, item.method);
    if (item.message !== undefined) assert.equal(result.error.message, item.message, item.method);
    else assert.ok(result.error.message.length > 0, item.method);
    const serialized = JSON.stringify(result);
    for (const leak of ['"stack"', 'bar.js', 'x.js:9', 'https://', 'token=abc']) {
      assert.ok(!serialized.includes(leak), `${item.method} 泄漏 ${leak}: ${serialized}`);
    }
  }
});

test('electronAPI 抛出/拒绝：toFailure 归一化、错误码分类、消息脱敏且无堆栈/IPC 包装', async () => {
  const stackError = new Error('boom https://secret.test/a?sig=1');
  stackError.stack = 'Error: boom\n    at secretStack (/home/user/secret.js:1:1)';
  const cases = [
    { name: 'sync throw', impl: () => { throw stackError; }, code: 'INTERNAL', message: 'boom [链接已隐藏]' },
    { name: 'RATE_LIMITED', impl: () => { throw Object.assign(new Error('too many'), { code: 'RATE_LIMITED' }); }, code: 'RATE_LIMITED' },
    { name: 'AbortError', impl: () => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), code: 'CANCELLED' },
    { name: 'ECONNRESET', impl: () => Promise.reject({ code: 'ECONNRESET', message: 'socket hang up' }), code: 'NETWORK_ERROR' },
    { name: '403', impl: () => Promise.reject({ status: 403, message: 'forbidden' }), code: 'PERMISSION_DENIED' },
    { name: 'IPC wrapper', impl: () => Promise.reject(new Error("Error invoking remote method 'get-settings': Error: 数据损坏 https://a.b/c")), code: 'INTERNAL', message: '数据损坏 [链接已隐藏]' },
    { name: 'throw string', impl: () => { throw 'raw failure https://x.y/z'; }, code: 'INTERNAL', message: 'raw failure [链接已隐藏]' },
    { name: 'throw number', impl: () => { throw 42; }, code: 'INTERNAL' },
  ];
  for (const item of cases) {
    const api = { getSettings: item.impl };
    const bridge = createElectronBridge(api);
    const result = await bridge.invoke('settings.get', {});
    assert.equal(result.ok, false, item.name);
    assert.equal(result.error.code, item.code, item.name);
    if (item.message !== undefined) assert.equal(result.error.message, item.message, item.name);
    assert.equal(result.error.details.method, 'settings.get', item.name);
    const serialized = JSON.stringify(result);
    for (const leak of ['"stack"', 'secretStack', 'secret.js', 'sig=1', 'get-settings', 'invoking remote method']) {
      assert.ok(!serialized.includes(leak), `${item.name} 泄漏 ${leak}: ${serialized}`);
    }
  }
});

test('bridge 取消：进入前 aborted 不调用 electronAPI；等待中 abort 返回 CANCELLED 并清理监听', async () => {
  const aborted = new AbortController();
  aborted.abort();
  let calls = 0;
  const bridge = createElectronBridge({
    getSettings: async () => {
      calls += 1;
      return { success: true, data: {} };
    },
  });
  const pre = await bridge.invoke('settings.get', {}, { signal: aborted.signal });
  assert.equal(pre.ok, false);
  assert.equal(pre.error.code, 'CANCELLED');
  assert.equal(calls, 0);

  const spy = spySignal();
  let resolvePending;
  const pending = new Promise(resolve => { resolvePending = resolve; });
  let methodCalls = 0;
  const pendingBridge = createElectronBridge({
    getSettings: () => {
      methodCalls += 1;
      return pending;
    },
  });
  const promise = pendingBridge.invoke('settings.get', {}, { signal: spy.signal, requestId: 'req-x' });
  assert.deepEqual(spy.counts(), { added: 1, removed: 0 });
  spy.controller.abort();
  const result = await promise;
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'CANCELLED');
  assert.equal(result.error.retryable, false);
  assert.deepEqual(spy.counts(), { added: 1, removed: 1 });

  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  resolvePending({ success: true, data: { late: true } });
  await new Promise(resolve => setTimeout(resolve, 20));
  process.off('unhandledRejection', onUnhandled);
  assert.equal(unhandled.length, 0);
  assert.equal(methodCalls, 1, '已在途调用会继续执行（副作用不撤销），但结果被忽略');
});

test('bridge 取消后底层拒绝不产生未处理拒绝；正常完成后移除监听', async () => {
  const spy = spySignal();
  let rejectPending;
  const pending = new Promise((resolve, reject) => { rejectPending = reject; });
  const bridge = createElectronBridge({ getSettings: () => pending });
  const promise = bridge.invoke('settings.get', {}, { signal: spy.signal });
  spy.controller.abort();
  const result = await promise;
  assert.equal(result.error.code, 'CANCELLED');
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  rejectPending(new Error('late reject'));
  await new Promise(resolve => setTimeout(resolve, 20));
  process.off('unhandledRejection', onUnhandled);
  assert.equal(unhandled.length, 0);
  assert.deepEqual(spy.counts(), { added: 1, removed: 1 });

  const spy2 = spySignal();
  const bridge2 = createElectronBridge({ getSettings: async () => ({ success: true, data: { ok: 1 } }) });
  const result2 = await bridge2.invoke('settings.get', {}, { signal: spy2.signal });
  assert.equal(result2.ok, true);
  assert.deepEqual(spy2.counts(), { added: 1, removed: 1 });
  spy2.controller.abort();
  assert.deepEqual(spy2.counts(), { added: 1, removed: 1 });
});

test('bridge 对缺少 addEventListener 的 signal 安全降级', async () => {
  const bridge = createElectronBridge({ getSettings: async () => ({ success: true, data: { a: 1 } }) });
  const okResult = await bridge.invoke('settings.get', {}, { signal: { aborted: false } });
  assert.equal(okResult.ok, true);
  const aborted = await bridge.invoke('settings.get', {}, { signal: { aborted: true } });
  assert.equal(aborted.error.code, 'CANCELLED');
});

test('bridge.subscribe：映射到真实订阅器、异常隔离、幂等退订', () => {
  const handlers = [];
  const removed = [];
  const errors = [];
  const api = {
    onDownloadProgress(cb) {
      handlers.push(cb);
      return () => removed.push(cb);
    },
  };
  const bridge = createElectronBridge(api, { onHandlerError: error => errors.push(error) });
  const received = [];
  const unsubscribe = bridge.subscribe('downloads.progress', data => received.push(data));
  assert.equal(handlers.length, 1);
  handlers[0]({ id: 't1', progress: 5 });
  assert.deepEqual(received, [{ id: 't1', progress: 5 }]);
  unsubscribe();
  assert.equal(removed.length, 1);
  unsubscribe();
  unsubscribe();
  assert.equal(removed.length, 1, '退订必须幂等');
  handlers[0]({ id: 't1', progress: 99 });
  assert.equal(received.length, 1, '退订后的晚到事件应被忽略');

  const throwing = createElectronBridge(
    { onDownloadProgress: cb => { handlers.push(cb); return () => {}; } },
    { onHandlerError: error => errors.push(error) }
  );
  const unsub = throwing.subscribe('downloads.progress', () => { throw new Error('handler failed https://leak.test'); });
  const cb = handlers.at(-1);
  assert.doesNotThrow(() => cb({ progress: 1 }));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].message, 'handler failed [链接已隐藏]');
  assert.equal(Object.prototype.hasOwnProperty.call(errors[0], 'stack'), false);
  assert.doesNotThrow(() => cb({ progress: 2 }));
  assert.equal(errors.length, 2);
  assert.doesNotThrow(() => unsub());
});

test('bridge.subscribe 降级与防御：未知事件/缺方法/订阅器抛错/退订抛错/非函数 handler', () => {
  const api = {
    onDownloadProgress: () => { throw new Error('subscribe boom'); },
    onDownloadCompleted() { return () => { throw new Error('unsubscribe boom'); }; },
    onDownloadFailed() { return undefined; },
  };
  const errors = [];
  const bridge = createElectronBridge(api, { onHandlerError: error => errors.push(error) });
  const unknownUnsub = bridge.subscribe('nope.event', () => {});
  assert.equal(typeof unknownUnsub, 'function');
  assert.doesNotThrow(() => unknownUnsub());
  assert.doesNotThrow(() => bridge.subscribe('account.updated', () => {})());
  let throwingUnsub;
  assert.doesNotThrow(() => { throwingUnsub = bridge.subscribe('downloads.progress', () => {}); });
  assert.equal(typeof throwingUnsub, 'function');
  assert.doesNotThrow(() => throwingUnsub());
  assert.equal(errors.length, 1);
  const completedUnsub = bridge.subscribe('downloads.completed', () => {});
  assert.doesNotThrow(() => completedUnsub());
  assert.doesNotThrow(() => completedUnsub());
  assert.equal(errors.length, 2);
  const failedUnsub = bridge.subscribe('downloads.failed', () => {});
  assert.doesNotThrow(() => failedUnsub());
  const noHandlerUnsub = bridge.subscribe('downloads.completed', 'nope');
  assert.equal(typeof noHandlerUnsub, 'function');
  assert.doesNotThrow(() => noHandlerUnsub());
  const emptyBridge = createElectronBridge(null);
  assert.doesNotThrow(() => emptyBridge.subscribe('downloads.progress', () => {})());
  assert.equal(typeof emptyBridge.invoke, 'function');
});

test('createElectronServices：下载进度事件端到端（订阅/异常忽略/退订）', () => {
  const handlers = [];
  let removedCount = 0;
  const { api } = createFakeElectronAPI({
    onDownloadProgress: cb => {
      handlers.push(cb);
      return () => { removedCount += 1; };
    },
  });
  const services = createElectronServices(api);
  const received = [];
  const unsubscribe = services.downloads.onProgress(data => received.push(data));
  assert.equal(handlers.length, 1);
  handlers[0]({ id: 't9', progress: 40 });
  assert.deepEqual(received, [{ id: 't9', progress: 40 }]);
  unsubscribe();
  assert.equal(removedCount, 1);
  handlers[0]({ id: 't9', progress: 80 });
  assert.equal(received.length, 1);

  const unsubThrowing = services.downloads.onProgress(() => { throw new Error('x'); });
  assert.equal(handlers.length, 2);
  assert.doesNotThrow(() => handlers[1]({ progress: 1 }));
  assert.doesNotThrow(() => unsubThrowing());
  assert.equal(removedCount, 2);
});

test('createElectronServicesFromWindow：读取 win.electronAPI；缺失时仍可构造且安全失败', async () => {
  const { api } = createFakeElectronAPI();
  const services = createElectronServicesFromWindow({ electronAPI: api });
  assert.equal(services.platform, 'electron');
  const settingsResult = await services.settings.get();
  assert.equal(settingsResult.ok, true);
  assert.deepEqual(settingsResult.data, { args: [] });

  for (const win of [undefined, null, {}, { electronAPI: null }, { electronAPI: 'nope' }]) {
    const missing = createElectronServicesFromWindow(win);
    assert.equal(missing.platform, 'electron');
    const result = await missing.settings.get();
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'UNSUPPORTED');
    assert.equal(result.error.details.method, 'settings.get');
    assert.equal(result.error.details.electronMethod, 'getSettings');
    const sync = await missing.sync.status();
    assert.equal(sync.ok, true);
    assert.equal(sync.data.available, false);
    const caps = await missing.system.capabilities();
    assert.equal(caps.ok, true);
    assert.equal(caps.data.platform, 'electron');
  }
});

test('Electron 能力快照：只反映 electronAPI 映射可用性；sync 固定不可用', async () => {
  const { api } = createFakeElectronAPI();
  const services = createElectronServices(api);
  const caps = (await services.system.capabilities()).data;
  assert.equal(caps.platform, 'electron');
  assert.equal(caps.runtime, 'electron');
  assert.equal(caps.catalog.series, true);
  assert.equal(caps.catalog.home, true);
  assert.equal(caps.search.query, true);
  assert.equal(caps.playback.prepare, true);
  assert.equal(caps.playback.compatTranscode, true);
  assert.equal(caps.playback.casting, true);
  assert.equal(caps.downloads.list, true);
  assert.equal(caps.downloads.progressEvents, true);
  assert.equal(caps.library.favorite, false);
  assert.equal(caps.library.follow, false);
  assert.equal(caps.library.local, true);
  assert.equal(caps.account.status, true);
  assert.equal(caps.settings.update, true);
  assert.equal(caps.update.check, true);
  assert.equal(caps.sync.available, false);
  assert.equal(caps.sync.reason, 'P10_NOT_WIRED');
  assert.equal(caps.sync.protocol, '1.0');
  assert.equal(caps.diagnostics.export, true);
  assert.equal(caps.system.openExternal, true);
  assert.equal(caps.system.openFolder, true);
  assert.equal(caps.systemMediaControls.available, false);
  assert.equal(caps.casting.available, true);

  const { api: partial } = createFakeElectronAPI();
  delete partial.getAccountStatus;
  delete partial.onDownloadProgress;
  delete partial.showInFolder;
  delete partial.openFolder;
  const partialServices = createElectronServices(partial);
  const partialCaps = (await partialServices.system.capabilities()).data;
  assert.equal(partialCaps.account.status, false);
  assert.equal(partialCaps.downloads.progressEvents, false);
  assert.equal(partialCaps.system.openFolder, false);
  assert.equal(partialCaps.catalog.series, true);
  const partialResult = await partialServices.account.status();
  assert.equal(partialResult.ok, false);
  assert.equal(partialResult.error.code, 'UNSUPPORTED');

  const emptyServices = createElectronServices(null);
  const emptyCaps = (await emptyServices.system.capabilities()).data;
  assert.equal(emptyCaps.catalog.home, false);
  assert.equal(emptyCaps.settings.get, false);
  assert.equal(emptyCaps.system.capabilities, true);
  assert.equal(emptyCaps.sync.available, false);
  assert.equal(Object.isFrozen(emptyCaps), false);
});

test('createElectronBridge：platform 选项、this 绑定、冻结与映射暴露', async () => {
  let selfOk = false;
  const api = {
    getSettings() {
      selfOk = this === api;
      return { success: true, data: { wrapped: true } };
    },
  };
  const bridge = createElectronBridge(api, { platform: 'electron-custom' });
  assert.equal(bridge.platform, 'electron-custom');
  assert.equal(bridge.capabilities.platform, 'electron-custom');
  assert.equal(bridge.mapping, ELECTRON_SERVICE_MAPPING);
  assert.equal(bridge.eventSources, ELECTRON_EVENT_SOURCES);
  assert.equal(Object.isFrozen(bridge), true);
  assert.equal(Object.isFrozen(bridge.capabilities), true);
  assert.equal(bridge.hasElectronMethod('getSettings'), true);
  assert.equal(bridge.hasElectronMethod('nope'), false);
  assert.equal(bridge.hasElectronMethod(42), false);
  const result = await bridge.invoke('settings.get', {});
  assert.deepEqual(result, { ok: true, data: { wrapped: true } });
  assert.equal(selfOk, true);
});

test('导出辅助函数：normalizeElectronResult / mapLegacyErrorCode / 消息脱敏', () => {
  assert.deepEqual(normalizeElectronResult({ success: true, data: 1 }), { ok: true, data: 1 });
  assert.deepEqual(normalizeElectronResult([1, 2], { method: 'x' }), { ok: true, data: [1, 2] });
  assert.deepEqual(normalizeElectronResult({ ok: true, data: { a: 1 } }), { ok: true, data: { a: 1 } });
  const failure = normalizeElectronResult({ success: false, error: '任务不存在' }, { method: 'downloads.resume' });
  assert.equal(failure.ok, false);
  assert.equal(failure.error.code, 'NOT_FOUND');
  assert.deepEqual(failure.error.details, { method: 'downloads.resume' });
  assert.equal(mapLegacyErrorCode('任务不存在'), 'NOT_FOUND');
  assert.equal(mapLegacyErrorCode('', 'RATE_LIMITED'), 'RATE_LIMITED');
  assert.equal(mapLegacyErrorCode('anything', 'NOT_A_CODE'), 'INTERNAL');
  assert.equal(mapLegacyErrorCode('请求超时'), 'TIMEOUT');
  assert.equal(sanitizeLegacyMessage('Error: 参数无效\n    at foo (x.js:1:1)'), '参数无效');
  assert.equal(sanitizeThrownMessage("Error invoking remote method 'get-settings': Error: 数据损坏"), '数据损坏');
  assert.equal(sanitizeThrownMessage(null), '');
});
