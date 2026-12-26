// SPDX-License-Identifier: GPL-3.0-only
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  gpuLaunchPolicy, applyGpuLaunchPolicy, readSettingsFile, parseEventXml,
  findRecentGpuHangEvents, decideGpuSafeMode, gpuEventQuery, scanWindowsGpuHangEventsSync,
  h264EncoderCandidates, GPU_HANG_WINDOW_MS,
} = require('./gpu-safety');

const eventXml = (provider, id, systemTime) =>
  `<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System>`
  + `<Provider Name='${provider}'/><EventID Qualifiers='0'>${id}</EventID>`
  + `<TimeCreated SystemTime='${systemTime}'/></System></Event>`;

test('normal launch keeps the existing HEVC and GPU switches', () => {
  const policy = gpuLaunchPolicy({ safeMode: false });
  assert.equal(policy.disableHardwareAcceleration, false);
  assert.deepEqual(policy.switches, [
    { name: 'enable-features', value: 'PlatformHEVCDecoderSupport,PlatformHEVCEncoderSupport' },
    { name: 'ignore-gpu-blocklist' },
    { name: 'disable-features', value: 'UseChromeOSDirectVideoDecoder' },
  ]);
});

test('safe mode disables hardware acceleration and drops every GPU-forcing switch', () => {
  const policy = gpuLaunchPolicy({ safeMode: true });
  assert.equal(policy.disableHardwareAcceleration, true);
  assert.deepEqual(policy.switches, []);
});

test('applyGpuLaunchPolicy calls Electron APIs in the expected order', () => {
  const calls = [];
  const app = {
    disableHardwareAcceleration: () => calls.push(['disableHardwareAcceleration']),
    commandLine: { appendSwitch: (name, value) => calls.push(['switch', name, value]) },
  };
  applyGpuLaunchPolicy(app, true);
  assert.deepEqual(calls, [['disableHardwareAcceleration']]);
  calls.length = 0;
  applyGpuLaunchPolicy(app, false);
  assert.deepEqual(calls, [
    ['switch', 'enable-features', 'PlatformHEVCDecoderSupport,PlatformHEVCEncoderSupport'],
    ['switch', 'ignore-gpu-blocklist', undefined],
    ['switch', 'disable-features', 'UseChromeOSDirectVideoDecoder'],
  ]);
});

test('readSettingsFile distinguishes missing files from valid empty settings', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-gpu-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(readSettingsFile(path.join(dir, 'missing.json')), null);
  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{not json');
  assert.equal(readSettingsFile(broken), null);
  const empty = path.join(dir, 'empty.json');
  fs.writeFileSync(empty, JSON.stringify({ tasks: [] }));
  assert.deepEqual(readSettingsFile(empty), {});
  const configured = path.join(dir, 'configured.json');
  fs.writeFileSync(configured, JSON.stringify({ settings: { gpu_safe_mode: true } }));
  assert.deepEqual(readSettingsFile(configured), { gpu_safe_mode: true });
});

test('parseEventXml extracts provider, id and fractional-second time', () => {
  const xml = eventXml('nvlddmkm', 14, '2026-12-20T11:43:56.1234567Z')
    + eventXml('Display', 4101, '2026-12-20T11:45:14.0000000Z')
    + '<Event><System><Provider Name=\'broken\'/></System></Event>';
  const events = parseEventXml(xml);
  assert.equal(events.length, 2);
  assert.deepEqual(events[0], { provider: 'nvlddmkm', id: 14, time: Date.parse('2026-12-20T11:43:56.123Z') });
  assert.equal(events[1].provider, 'Display');
  assert.equal(events[1].id, 4101);
  assert.deepEqual(parseEventXml(''), []);
});

test('parseEventXml accepts double-quoted XML attributes and rejects mixed-quote attributes', () => {
  const xml = '<Event><System><Provider Name="nvlddmkm"/><EventID>14</EventID>'
    + '<TimeCreated SystemTime="2026-12-20T11:43:56.123Z"/></System></Event>'
    + '<Event><System><Provider Name=\'broken"/><EventID>14</EventID>'
    + '<TimeCreated SystemTime="2026-12-20T11:43:56Z"/></System></Event>';
  assert.deepEqual(parseEventXml(xml), [{ provider: 'nvlddmkm', id: 14, time: Date.parse('2026-12-20T11:43:56.123Z') }]);
});

test('findRecentGpuHangEvents keeps only driver-hang signatures inside the window', () => {
  const now = Date.parse('2026-12-20T12:00:00.000Z');
  const recent = now - 60 * 60 * 1000;
  const stale = now - GPU_HANG_WINDOW_MS - 1000;
  const future = now + 10 * 60 * 1000;
  const events = [
    { provider: 'nvlddmkm', id: 14, time: recent },
    { provider: 'NVLDdmkm', id: 14, time: stale },
    { provider: 'Display', id: 4101, time: recent - 1000 },
    { provider: 'nvlddmkm', id: 153, time: recent - 2000 },
    { provider: 'Display', id: 4101, time: future },
    { provider: 'Service Control Manager', id: 7023, time: recent },
  ];
  const found = findRecentGpuHangEvents(events, { now });
  assert.deepEqual(found.map(event => [event.provider, event.id]), [['nvlddmkm', 14], ['Display', 4101]]);
});

test('decideGpuSafeMode respects explicit choices and auto-enables only on recent events', () => {
  const now = Date.parse('2026-12-20T12:00:00.000Z');
  const events = [{ provider: 'nvlddmkm', id: 14, time: now - 1000 }];
  assert.deepEqual(
    { ...decideGpuSafeMode({ settings: { gpu_safe_mode: true }, events, now }), events: undefined },
    { safeMode: true, auto: false, reason: 'manual', events: undefined });
  assert.equal(decideGpuSafeMode({ settings: { gpu_safe_mode: false }, events, now }).safeMode, false);
  const auto = decideGpuSafeMode({ settings: {}, events, now });
  assert.equal(auto.safeMode, true);
  assert.equal(auto.auto, true);
  assert.equal(auto.reason, 'driver-reset');
  assert.equal(auto.events.length, 1);
  const none = decideGpuSafeMode({ settings: {}, events: [], now });
  assert.equal(none.safeMode, false);
  assert.equal(none.auto, false);
  const stale = decideGpuSafeMode({ settings: null, events: [{ provider: 'nvlddmkm', id: 14, time: now - GPU_HANG_WINDOW_MS - 1 }], now });
  assert.equal(stale.safeMode, false);
});

test('Windows event scan uses the targeted query and tolerates failures', () => {
  const calls = [];
  const now = Date.parse('2026-12-20T12:00:00.000Z');
  const execFileSyncImpl = (file, args, options) => {
    calls.push({ file, args, options });
    return eventXml('nvlddmkm', 14, '2026-12-20T11:43:56.000Z') + eventXml('nvlddmkm', 153, '2026-12-20T11:44:00.000Z');
  };
  const events = scanWindowsGpuHangEventsSync({ platform: 'win32', now, execFileSyncImpl, env: { SystemRoot: 'C:\\Windows' } });
  assert.equal(events.length, 1);
  assert.equal(events[0].id, 14);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, path.join('C:\\Windows', 'System32', 'wevtutil.exe'));
  assert.deepEqual(calls[0].args.slice(0, 3), ['qe', 'System', `/q:${gpuEventQuery()}`]);
  assert.ok(calls[0].args.includes('/f:xml'));
  assert.equal(calls[0].options.timeout, 1500);
  assert.deepEqual(scanWindowsGpuHangEventsSync({ platform: 'darwin', now, execFileSyncImpl }), []);
  assert.deepEqual(scanWindowsGpuHangEventsSync({
    platform: 'win32', now, env: { SystemRoot: 'C:\\Windows' },
    execFileSyncImpl: () => { throw new Error('timeout'); },
  }), []);
});

test('safe mode restricts compatibility transcoding to the software encoder', () => {
  const available = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_mf', 'libx264'];
  assert.deepEqual(h264EncoderCandidates({ platform: 'win32', available, safeMode: false }),
    ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_mf', 'libx264']);
  assert.deepEqual(h264EncoderCandidates({ platform: 'win32', available, safeMode: true }), ['libx264']);
  assert.deepEqual(h264EncoderCandidates({ platform: 'darwin', available: ['h264_videotoolbox'], safeMode: false }),
    ['h264_videotoolbox', 'libx264']);
  assert.deepEqual(h264EncoderCandidates({ platform: 'win32', available: [], safeMode: true }), ['libx264']);
});
