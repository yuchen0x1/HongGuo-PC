// Offline checks for GPU safe mode launch policy, settings normalization and software-only transcoding.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const gpuSafety = require('../src/native/gpu-safety');

const source = path.resolve(__dirname, '../main.js');
const req = createRequire(source);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-gpu-safety-'));
let failures = 0, serial = 0;

function load({ data = null, packaged = false, platform = process.platform, scanEvents = [], probeSuccess = 'libx264' } = {}) {
  const dir = path.join(root, String(++serial));
  fs.mkdirSync(dir);
  if (data) fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(data));
  const handlers = {}, app = new EventEmitter();
  const calls = { disableHardwareAcceleration: 0, switches: [] };
  Object.assign(app, {
    isPackaged: packaged, getVersion: () => 'test', getPath: () => dir,
    disableHardwareAcceleration: () => { calls.disableHardwareAcceleration++; },
    commandLine: { appendSwitch: (name, value) => calls.switches.push([name, value]) },
    requestSingleInstanceLock: () => true, whenReady: () => ({ then() {} }),
  });
  // Simulate the target platform independently of the CI host (Linux runs the same checks).
  const simulatedProcess = new Proxy(process, {
    get(target, property) {
      if (property === 'platform') return platform;
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const electron = { app, ipcMain: { handle: (name, fn) => handlers[name] = fn }, protocol: { registerSchemesAsPrivileged() {}, handle() {} } };
  const probes = [];
  const childProcess = {
    execFile(file, args, options, callback) {
      const child = new EventEmitter();
      child.kill = () => true;
      setImmediate(() => {
        if (args.includes('-encoders')) return callback(null, 'h264_nvenc\nh264_qsv\nh264_amf\nh264_mf\nlibx264\n');
        const enc = args[args.indexOf('-c:v') + 1];
        probes.push(enc);
        callback(enc === probeSuccess ? null : new Error('unsupported encoder'), '');
      });
      return child;
    },
  };
  const originalScan = gpuSafety.scanWindowsGpuHangEventsSync;
  gpuSafety.scanWindowsGpuHangEventsSync = () => scanEvents;
  let context;
  try {
    context = vm.createContext({
      require: name => name === 'electron' ? electron
        : name === 'child_process' ? childProcess
        : name === './src/store' ? { getSettings: () => data?.settings || {} }
        : req(name),
      __dirname: path.dirname(source), process: simulatedProcess, Buffer, URL, Response, Request, Headers,
      AbortController, setTimeout, clearTimeout,
      console: { log() {}, warn() {}, error() {} },
    });
    vm.runInContext(fs.readFileSync(source, 'utf8'), context, { filename: source });
  } finally {
    gpuSafety.scanWindowsGpuHangEventsSync = originalScan;
  }
  require('./fixtures/trusted-ipc.cjs')(context, handlers);
  return { context, calls, probes, run: code => vm.runInContext(code, context) };
}

async function check(name, fn) {
  try { await fn(); console.log('PASS ' + name); }
  catch (error) { failures++; console.error('FAIL ' + name + ': ' + error.message); }
}

(async () => {
  await check('normal launch keeps existing HEVC and blocklist switches', async () => {
    const h = load();
    assert.equal(h.calls.disableHardwareAcceleration, 0);
    assert.deepEqual(h.calls.switches.map(item => item[0]),
      ['enable-features', 'ignore-gpu-blocklist', 'disable-features']);
    assert.equal(h.run('gpuLaunch.safeMode'), false);
  });

  await check('explicit GPU safe mode disables hardware acceleration and skips GPU switches', async () => {
    const h = load({ data: { settings: { gpu_safe_mode: true } } });
    assert.equal(h.calls.disableHardwareAcceleration, 1);
    assert.deepEqual(h.calls.switches, []);
    assert.equal(h.run('gpuLaunch.safeMode'), true);
    assert.equal(h.run('gpuLaunch.auto'), false);
  });

  await check('packaged Windows profile without a choice auto-enables safe mode after a recent GPU reset', async () => {
    const now = Date.now();
    const h = load({
      packaged: true,
      platform: 'win32',
      data: { settings: { root: root } },
      scanEvents: [{ provider: 'nvlddmkm', id: 14, time: now - 60 * 1000 }],
    });
    assert.equal(h.calls.disableHardwareAcceleration, 1);
    assert.deepEqual(h.calls.switches, []);
    assert.equal(h.run('gpuLaunch.safeMode'), true);
    assert.equal(h.run('gpuLaunch.auto'), true);
    assert.equal(h.run('gpuLaunch.reason'), 'driver-reset');
  });

  await check('unpackaged, new profile and explicitly disabled profiles never auto-enable', async () => {
    const events = [{ provider: 'nvlddmkm', id: 14, time: Date.now() - 1000 }];
    const unpackaged = load({ packaged: false, data: { settings: {} }, scanEvents: events });
    assert.equal(unpackaged.run('gpuLaunch.safeMode'), false);
    const fresh = load({ packaged: true, data: null, scanEvents: events });
    assert.equal(fresh.run('gpuLaunch.safeMode'), false);
    const disabled = load({ packaged: true, data: { settings: { gpu_safe_mode: false } }, scanEvents: events });
    assert.equal(disabled.run('gpuLaunch.safeMode'), false);
    assert.equal(disabled.calls.disableHardwareAcceleration, 0);
  });

  await check('saving the GPU safe mode switch clears the auto marker and preserves it for unrelated saves', async () => {
    const h = load();
    const auto = h.run('applyEditableSettings')({ gpu_safe_mode: true, gpu_safe_mode_auto: true }, { gpu_safe_mode: true });
    assert.equal(auto.gpu_safe_mode, true);
    assert.equal(auto.gpu_safe_mode_auto, true);
    const unrelated = h.run('applyEditableSettings')({ gpu_safe_mode: true, gpu_safe_mode_auto: true }, { root: 'D:/x' });
    assert.equal(unrelated.gpu_safe_mode, true);
    assert.equal(unrelated.gpu_safe_mode_auto, true);
    const off = h.run('applyEditableSettings')({ gpu_safe_mode: true, gpu_safe_mode_auto: true }, { gpu_safe_mode: false });
    assert.equal(off.gpu_safe_mode, false);
    assert.equal(off.gpu_safe_mode_auto, false);
    const manual = h.run('applyEditableSettings')({}, { gpu_safe_mode: true });
    assert.equal(manual.gpu_safe_mode, true);
    assert.equal(manual.gpu_safe_mode_auto, false);
  });

  await check('safe mode probes and selects only libx264 for compatibility transcoding', async () => {
    const h = load({ data: { settings: { gpu_safe_mode: true } }, probeSuccess: 'h264_nvenc' });
    const encoder = await h.run('pickH264Encoder')('/fixture/ffmpeg');
    assert.equal(encoder, 'libx264');
    assert.deepEqual(h.probes, ['libx264']);
  });

  await check('normal mode still selects hardware encoding when available', async () => {
    const h = load({ probeSuccess: 'h264_nvenc' });
    const encoder = await h.run('pickH264Encoder')('/fixture/ffmpeg');
    assert.equal(encoder, 'h264_nvenc');
    assert.deepEqual(h.probes, ['h264_nvenc']);
  });

  assert.equal(failures, 0, `${failures} GPU safety checks failed`);
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; })
  .finally(() => fs.rmSync(root, { recursive: true, force: true }));
