// AppServices 纯服务层测试：统一信封、异常脱敏、取消语义、能力合并、事件订阅与 sync 不可用。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServices, SERVICE_METHODS, serviceMethodNames } from '../app-services.mjs';

function createBridge({ onInvoke, platform = 'fake', capabilities, subscribe } = {}) {
  const calls = [];
  const bridge = {
    platform,
    invoke(method, payload, context) {
      calls.push({ method, payload, context });
      if (onInvoke) return onInvoke(method, payload, context);
      return Promise.resolve({ ok: true, data: { echo: method, payload } });
    },
  };
  if (capabilities !== undefined) bridge.capabilities = capabilities;
  if (subscribe) bridge.subscribe = subscribe;
  return { bridge, calls };
}

function callService(services, method, payload, context) {
  const [domain, name] = method.split('.');
  return services[domain][name](payload, context);
}

// 带计数/清理计数的 AbortSignal 包装，用于验证监听器是否被移除。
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

test('全部 31 个服务方法：成功路径返回统一 ok 信封，每个域至少一个成功路径', async () => {
  assert.deepEqual(serviceMethodNames(), [...SERVICE_METHODS]);
  const { bridge, calls } = createBridge();
  const services = createAppServices({ bridge });
  const localMethods = new Set(['sync.status', 'system.capabilities']);
  const succeededByDomain = new Set();
  for (const method of SERVICE_METHODS) {
    const before = calls.length;
    const result = await callService(services, method, {});
    assert.equal(result.ok, true, `${method}: ${JSON.stringify(result)}`);
    assert.ok(Object.prototype.hasOwnProperty.call(result, 'data'), `${method} 缺少 data`);
    if (localMethods.has(method)) {
      assert.equal(calls.length, before, `${method} 不应经过 bridge`);
    } else {
      assert.equal(calls.length, before + 1, `${method} 应调用 bridge 一次`);
      assert.equal(calls.at(-1).method, method);
      assert.deepEqual(result.data, { echo: method, payload: {} });
    }
    succeededByDomain.add(method.split('.')[0]);
  }
  assert.deepEqual([...succeededByDomain].sort(), [...new Set(SERVICE_METHODS.map(m => m.split('.')[0]))].sort());
});

test('信封归一化：原始值/数组/null/已有信封都统一为 AppResult', async () => {
  const cases = [
    { name: 'raw string', value: 'hello', check: result => assert.equal(result.data, 'hello') },
    { name: 'raw number 0', value: 0, check: result => assert.equal(result.data, 0) },
    { name: 'raw null', value: null, check: result => assert.equal(result.data, null) },
    { name: 'raw undefined', value: undefined, check: result => assert.equal(result.data, null) },
    { name: 'raw array', value: [1, { a: 2 }], check: result => assert.deepEqual(result.data, [1, { a: 2 }]) },
    { name: 'raw object', value: { signedIn: true }, check: result => assert.deepEqual(result.data, { signedIn: true }) },
    { name: 'ok envelope', value: { ok: true, data: { x: 1 }, extra: 'ignored' }, check: result => assert.deepEqual(result.data, { x: 1 }) },
    { name: 'ok envelope without data', value: { ok: true }, check: result => assert.equal(result.data, null) },
    {
      name: 'failure envelope',
      value: { ok: false, error: { code: 'NOT_FOUND', message: '不存在 https://secret.test/x?sig=1', retryable: false } },
      check: result => {
        assert.equal(result.error.code, 'NOT_FOUND');
        assert.ok(!result.error.message.includes('https://'));
        assert.ok(!JSON.stringify(result).includes('sig=1'));
      },
      expectedOk: false,
    },
    { name: 'ok:false without error', value: { ok: false }, check: result => assert.equal(result.error.code, 'INTERNAL'), expectedOk: false },
    {
      name: 'ok:false unknown code',
      value: { ok: false, error: { code: 'BOGUS', message: 'x' } },
      check: result => assert.equal(result.error.code, 'INTERNAL'),
      expectedOk: false,
    },
  ];
  for (const item of cases) {
    const { bridge } = createBridge({ onInvoke: () => item.value });
    const services = createAppServices({ bridge });
    const result = await services.catalog.home({});
    const expectedOk = item.expectedOk !== undefined ? item.expectedOk : true;
    assert.equal(result.ok, expectedOk, item.name);
    assert.equal(typeof result, 'object', item.name);
    item.check(result);
  }
});

test('bridge 抛出/拒绝：toFailure 归一化并脱敏，不透传堆栈或 URL', async () => {
  const error = new Error('boom https://example.test/a?token=secret');
  error.stack = 'Error: boom\n    at secretFn (/home/user/secret.js:1:1)';
  const cases = [
    { name: 'sync throw', invoke: () => { throw error; }, code: 'INTERNAL' },
    { name: 'reject', invoke: () => Promise.reject(error), code: 'INTERNAL' },
    { name: 'RATE_LIMITED code', invoke: () => Promise.reject(Object.assign(new Error('too many'), { code: 'RATE_LIMITED' })), code: 'RATE_LIMITED' },
    { name: 'AbortError name', invoke: () => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), code: 'CANCELLED' },
    { name: '401 status', invoke: () => Promise.reject({ status: 401, message: 'unauthorized' }), code: 'AUTH_REQUIRED' },
    { name: '403 status', invoke: () => Promise.reject({ statusCode: 403, message: 'forbidden' }), code: 'PERMISSION_DENIED' },
    { name: '503 response', invoke: () => Promise.reject({ response: { status: 503 }, message: 'unavailable' }), code: 'UPSTREAM_ERROR' },
    { name: 'ECONNRESET', invoke: () => Promise.reject({ code: 'ECONNRESET', message: 'socket hang up' }), code: 'NETWORK_ERROR' },
    { name: 'string rejection', invoke: () => Promise.reject('plain failure https://leak.test?x=1'), code: 'INTERNAL' },
    { name: 'non-object rejection', invoke: () => Promise.reject(42), code: 'INTERNAL' },
  ];
  for (const item of cases) {
    const { bridge } = createBridge({ onInvoke: item.invoke });
    const services = createAppServices({ bridge });
    const result = await services.catalog.home({});
    assert.equal(result.ok, false, item.name);
    assert.equal(result.error.code, item.code, item.name);
    assert.equal(typeof result.error.message, 'string');
    const serialized = JSON.stringify(result);
    assert.ok(!serialized.includes('"stack"'), item.name);
    assert.ok(!serialized.includes('secret.js'), item.name);
    assert.ok(!serialized.includes('https://'), item.name);
    assert.ok(!serialized.includes('token=secret'), item.name);
    assert.deepEqual(result.error.details, { method: 'catalog.home' }, item.name);
  }
});

test('bridge 抛错时所有方法都返回失败信封而不外抛；本地方法仍可用', async () => {
  const { bridge } = createBridge({ onInvoke: () => { throw new Error('bridge down'); } });
  const services = createAppServices({ bridge });
  const local = new Set(['sync.status', 'system.capabilities']);
  for (const method of SERVICE_METHODS) {
    const result = await callService(services, method, {});
    if (local.has(method)) {
      assert.equal(result.ok, true, method);
    } else {
      assert.equal(result.ok, false, method);
      assert.equal(result.error.code, 'INTERNAL', method);
      assert.equal(result.error.details.method, method);
    }
  }
});

test('进入前已 abort：所有方法立即返回 CANCELLED 且不调用 bridge', async () => {
  const controller = new AbortController();
  controller.abort();
  const { bridge, calls } = createBridge();
  const services = createAppServices({ bridge });
  for (const method of SERVICE_METHODS) {
    const result = await callService(services, method, {}, { signal: controller.signal, requestId: 'r' });
    assert.equal(result.ok, false, method);
    assert.equal(result.error.code, 'CANCELLED', method);
    assert.equal(result.error.retryable, false, method);
  }
  assert.equal(calls.length, 0);
});

test('等待中 abort：返回 CANCELLED、清理监听、晚到拒绝被忽略', async () => {
  const { controller, signal, counts } = spySignal();
  let settle;
  const pending = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  let receivedContext;
  const { bridge, calls } = createBridge({
    onInvoke: (method, payload, context) => {
      receivedContext = context;
      return pending;
    },
  });
  const services = createAppServices({ bridge });
  const resultPromise = services.catalog.browse({ source: 'hongguo' }, { signal, requestId: 'req-42' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'catalog.browse');
  assert.deepEqual(calls[0].payload, { source: 'hongguo' });
  assert.equal(receivedContext.requestId, 'req-42');
  assert.equal(receivedContext.signal, signal);
  assert.deepEqual(counts(), { added: 1, removed: 0 });
  controller.abort();
  const result = await resultPromise;
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'CANCELLED');
  assert.equal(result.error.retryable, false);
  assert.deepEqual(counts(), { added: 1, removed: 1 });

  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  settle.reject(new Error('late failure https://secret.test'));
  await new Promise(resolve => setTimeout(resolve, 20));
  process.off('unhandledRejection', onUnhandled);
  assert.equal(unhandled.length, 0);
});

test('完成后清理 abort 监听：迟到 abort 不影响已返回结果', async () => {
  const { controller, signal, counts } = spySignal();
  let resolvePending;
  const pending = new Promise(resolve => { resolvePending = resolve; });
  const { bridge } = createBridge({ onInvoke: () => pending });
  const services = createAppServices({ bridge });
  const promise = services.settings.get({}, { signal, requestId: 'r1' });
  assert.deepEqual(counts(), { added: 1, removed: 0 });
  resolvePending({ ok: true, data: { theme: 'dark' } });
  const result = await promise;
  assert.deepEqual(result, { ok: true, data: { theme: 'dark' } });
  assert.deepEqual(counts(), { added: 1, removed: 1 });
  controller.abort();
  assert.deepEqual(counts(), { added: 1, removed: 1 });
});

test('signal 缺少 addEventListener 或为非对象时不导致异常', async () => {
  const { bridge } = createBridge();
  const services = createAppServices({ bridge });
  const normal = await services.catalog.home({}, { signal: { aborted: false } });
  assert.equal(normal.ok, true);
  const aborted = await services.catalog.home({}, { signal: { aborted: true } });
  assert.equal(aborted.error.code, 'CANCELLED');
  const weird = await services.catalog.home({}, { signal: 'signal-like' });
  assert.equal(weird.ok, true);
});

test('非法 payload 返回 VALIDATION_ERROR 且不调用 bridge；null/undefined 视为 {}', async () => {
  const { bridge, calls } = createBridge();
  const services = createAppServices({ bridge });
  for (const method of SERVICE_METHODS) {
    for (const bad of ['text', 12, [1, 2], true]) {
      const result = await callService(services, method, bad);
      assert.equal(result.ok, false, `${method} ${JSON.stringify(bad)}`);
      assert.equal(result.error.code, 'VALIDATION_ERROR');
      assert.equal(result.error.code, 'VALIDATION_ERROR');
      assert.equal(result.error.details.method, method);
    }
  }
  assert.equal(calls.length, 0);
  const okNull = await services.catalog.home(null);
  assert.equal(okNull.ok, true);
  assert.deepEqual(calls.at(-1).payload, {});
  const okUndefined = await services.settings.get(undefined);
  assert.equal(okUndefined.ok, true);
  assert.deepEqual(calls.at(-1).payload, {});
});

test('缺少/非法 bridge：普通方法 UNSUPPORTED，本地方法可用；invoke 未知方法 UNSUPPORTED', async () => {
  for (const options of [undefined, null, {}, { bridge: null }, { bridge: {} }, { bridge: 'nope' }]) {
    const services = createAppServices(options);
    const result = await services.catalog.home({});
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'UNSUPPORTED');
    assert.equal(result.error.details.method, 'catalog.home');
    assert.equal(result.error.details.reason, 'BRIDGE_UNAVAILABLE');
    const sync = await services.sync.status();
    assert.deepEqual(sync, { ok: true, data: { available: false, protocol: '1.0', reason: 'P10_NOT_WIRED' } });
    const caps = await services.system.capabilities();
    assert.equal(caps.ok, true);
    assert.equal(caps.data.platform, 'unknown');
    assert.equal(caps.data.sync.available, false);
  }
  const { bridge } = createBridge();
  const services = createAppServices({ bridge });
  const unknown = await services.invoke('nope.method', {});
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, 'UNSUPPORTED');
  assert.equal(unknown.error.details.method, 'nope.method');
  assert.equal(unknown.error.details.reason, 'UNKNOWN_METHOD');
  const notString = await services.invoke(42, {});
  assert.equal(notString.error.code, 'UNSUPPORTED');
  assert.equal(notString.error.details.method, '42');
});

test('requestId 与 signal 透传给 bridge；缺省时字段为 undefined', async () => {
  const { bridge, calls } = createBridge();
  const services = createAppServices({ bridge });
  await services.catalog.series({ seriesId: 's1' }, { requestId: 'req-7' });
  assert.equal(calls[0].context.requestId, 'req-7');
  assert.equal(calls[0].context.signal, undefined);
  await services.invoke('catalog.series', { seriesId: 's1' });
  assert.equal(calls[1].context.requestId, undefined);
  assert.equal(typeof calls[1].context, 'object');
  const controller = new AbortController();
  const pending = services.invoke('catalog.series', { seriesId: 's1' }, { signal: controller.signal, requestId: 'r2' });
  assert.equal(calls[2].context.signal, controller.signal);
  assert.equal(calls[2].context.requestId, 'r2');
  controller.abort();
  const result = await pending;
  assert.equal(result.error.code, 'CANCELLED');
  const weird = await services.catalog.home({}, 'not-an-object');
  assert.equal(weird.ok, true);
});

test('sync.status 固定返回 available:false / P10_NOT_WIRED，不经过 bridge，每次新对象', async () => {
  const { bridge, calls } = createBridge();
  const services = createAppServices({ bridge });
  const first = await services.sync.status({});
  const second = await services.invoke('sync.status', {}, { requestId: 'r' });
  assert.deepEqual(first, { ok: true, data: { available: false, protocol: '1.0', reason: 'P10_NOT_WIRED' } });
  assert.deepEqual(second, first);
  assert.notEqual(first.data, second.data);
  assert.equal(calls.length, 0);
  const { bridge: claiming } = createBridge({ capabilities: { sync: { available: true, protocol: '9.9' } } });
  const claimedServices = createAppServices({ bridge: claiming });
  const claimed = await claimedServices.sync.status();
  assert.equal(claimed.data.available, false);
  assert.equal(claimed.data.reason, 'P10_NOT_WIRED');
});

test('system.capabilities：合并 bridge/显式能力，平台字段权威，sync 始终不可用，返回副本', async () => {
  const { bridge, calls } = createBridge({
    platform: 'fake-platform',
    capabilities: { downloads: { background: true, progressEvents: false }, systemMediaControls: { available: false } },
  });
  const services = createAppServices({ bridge });
  const result = await services.system.capabilities();
  assert.equal(result.ok, true);
  assert.equal(calls.length, 0);
  assert.equal(result.data.platform, 'fake-platform');
  assert.equal(result.data.coreProtocol, '1.0');
  assert.equal(typeof result.data.productVersion, 'string');
  assert.equal(result.data.downloads.background, true);
  assert.equal(result.data.downloads.progressEvents, false);
  assert.deepEqual(result.data.systemMediaControls, { available: false });
  assert.equal(result.data.sync.available, false);
  assert.equal(result.data.sync.protocol, '1.0');
  assert.equal(result.data.sync.reason, 'P10_NOT_WIRED');
  result.data.downloads.background = false;
  result.data.platform = 'mutated';
  const again = await services.system.capabilities();
  assert.equal(again.data.downloads.background, true);
  assert.equal(again.data.platform, 'fake-platform');

  const { bridge: bridge2 } = createBridge({ platform: 'fake', capabilities: { downloads: { background: true }, sync: { available: true } } });
  const explicit = createAppServices({
    bridge: bridge2,
    platform: 'electron',
    capabilities: { playback: { compatTranscode: true }, downloads: { quality: 'high' }, platform: 'spoofed', sync: { available: true, reason: 'FAKE' } },
  });
  const caps = await explicit.system.capabilities();
  assert.equal(caps.data.platform, 'electron');
  assert.equal(caps.data.playback.compatTranscode, true);
  assert.equal(caps.data.downloads.background, true);
  assert.equal(caps.data.downloads.quality, 'high');
  assert.equal(caps.data.sync.available, false);
  assert.equal(caps.data.sync.reason, 'P10_NOT_WIRED');
  assert.equal(caps.data.sync.protocol, '1.0');

  const odd = createAppServices({ bridge: bridge2, capabilities: 'nope' });
  const oddCaps = await odd.system.capabilities();
  assert.equal(oddCaps.data.sync.available, false);
  assert.equal(oddCaps.data.downloads.background, true);
});

test('downloads.onProgress：订阅/退订/幂等退订/忽略晚到事件', async () => {
  const subs = [];
  const subscribe = (event, handler) => {
    const entry = { event, handler, unsubscribed: 0 };
    subs.push(entry);
    return () => { entry.unsubscribed += 1; };
  };
  const { bridge } = createBridge({ subscribe });
  const services = createAppServices({ bridge });
  const received = [];
  const unsubscribe = services.downloads.onProgress(data => received.push(data));
  assert.equal(typeof unsubscribe, 'function');
  assert.equal(subs.length, 1);
  assert.equal(subs[0].event, 'downloads.progress');
  subs[0].handler({ id: 't1', progress: 10 });
  subs[0].handler({ id: 't1', progress: 20 });
  assert.deepEqual(received, [{ id: 't1', progress: 10 }, { id: 't1', progress: 20 }]);
  unsubscribe();
  assert.equal(subs[0].unsubscribed, 1);
  unsubscribe();
  unsubscribe();
  assert.equal(subs[0].unsubscribed, 1, '重复退订只能调用一次底层退订');
  subs[0].handler({ id: 't1', progress: 30 });
  assert.equal(received.length, 2, '退订后的晚到事件应被忽略');
});

test('事件处理器异常被捕获忽略：不冒泡、不影响后续事件与退订', () => {
  let inner;
  const removed = [];
  const subscribe = (event, handler) => {
    inner = handler;
    return () => removed.push(event);
  };
  const { bridge } = createBridge({ subscribe });
  const services = createAppServices({ bridge });
  let calls = 0;
  const unsubscribe = services.downloads.onProgress(() => {
    calls += 1;
    throw new Error('handler exploded https://leak.test');
  });
  assert.doesNotThrow(() => inner({ progress: 1 }));
  assert.equal(calls, 1);
  assert.doesNotThrow(() => inner({ progress: 2 }));
  assert.equal(calls, 2);
  assert.doesNotThrow(() => unsubscribe());
  assert.deepEqual(removed, ['downloads.progress']);
  assert.doesNotThrow(() => inner({ progress: 3 }));
  assert.equal(calls, 2);
});

test('事件订阅异常与缺失 subscribe：安全退化为 no-op', () => {
  const { bridge: noSub } = createBridge();
  const servicesNoSub = createAppServices({ bridge: noSub });
  const unsubNoSub = servicesNoSub.downloads.onProgress(() => {});
  assert.equal(typeof unsubNoSub, 'function');
  assert.doesNotThrow(() => unsubNoSub());
  assert.doesNotThrow(() => unsubNoSub());

  const { bridge: throwing } = createBridge({ subscribe: () => { throw new Error('subscribe failed'); } });
  const servicesThrowing = createAppServices({ bridge: throwing });
  let unsubThrowing;
  assert.doesNotThrow(() => { unsubThrowing = servicesThrowing.downloads.onProgress(() => {}); });
  assert.equal(typeof unsubThrowing, 'function');
  assert.doesNotThrow(() => unsubThrowing());

  const { bridge: innerThrows } = createBridge({ subscribe: () => () => { throw new Error('unsubscribe failed'); } });
  const servicesInner = createAppServices({ bridge: innerThrows });
  const unsubInner = servicesInner.downloads.onProgress(() => {});
  assert.doesNotThrow(() => unsubInner());
  assert.doesNotThrow(() => unsubInner());

  let subscribeCalled = 0;
  const { bridge: counted } = createBridge({ subscribe: () => { subscribeCalled += 1; return () => {}; } });
  const services = createAppServices({ bridge: counted });
  for (const bad of [undefined, null, 'text', 42]) {
    const fn = services.downloads.onProgress(bad);
    assert.equal(typeof fn, 'function');
    assert.doesNotThrow(() => fn());
  }
  assert.equal(subscribeCalled, 0);
});
