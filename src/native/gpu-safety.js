// SPDX-License-Identifier: GPL-3.0-only
// GPU 安全模式：显卡驱动在播放中重置（如 NVIDIA nvlddmkm Event 14 / 系统 TDR）
// 会导致画面冻结、声音继续，只有显示重置才能恢复。应用侧避免继续驱动 GPU：
// 关闭硬件加速、不再强制 HEVC 硬解/忽略 GPU 黑名单，并让兼容转码只用软件编码器。
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const GPU_SAFE_MODE_KEY = 'gpu_safe_mode';
const GPU_SAFE_MODE_AUTO_KEY = 'gpu_safe_mode_auto';
const GPU_HANG_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
// 只匹配明确的显卡驱动失败/超时恢复签名；普通 Display 信息事件不参与判定。
const GPU_HANG_EVENTS = Object.freeze([
  Object.freeze({ provider: 'nvlddmkm', ids: Object.freeze([14]) }),
  Object.freeze({ provider: 'Display', ids: Object.freeze([4101]) }),
]);
const NORMAL_SWITCHES = Object.freeze([
  Object.freeze({ name: 'enable-features', value: 'PlatformHEVCDecoderSupport,PlatformHEVCEncoderSupport' }),
  Object.freeze({ name: 'ignore-gpu-blocklist' }),
  Object.freeze({ name: 'disable-features', value: 'UseChromeOSDirectVideoDecoder' }),
]);

function gpuLaunchPolicy({ safeMode = false } = {}) {
  return safeMode
    ? { disableHardwareAcceleration: true, switches: [] }
    : { disableHardwareAcceleration: false, switches: NORMAL_SWITCHES.map(item => ({ ...item })) };
}

function applyGpuLaunchPolicy(app, safeMode = false) {
  const policy = gpuLaunchPolicy({ safeMode });
  if (policy.disableHardwareAcceleration) app?.disableHardwareAcceleration?.();
  for (const item of policy.switches) {
    if (item.value === undefined) app?.commandLine?.appendSwitch?.(item.name);
    else app?.commandLine?.appendSwitch?.(item.name, item.value);
  }
  return policy;
}

/** 读取 data.json 的 settings；文件缺失/损坏返回 null，避免把新资料误判为可自动检测。 */
function readSettingsFile(filePath) {
  try {
    const document = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!document || typeof document !== 'object' || Array.isArray(document)) return null;
    const settings = document.settings;
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return {};
    return settings;
  } catch (_) {
    return null;
  }
}

function parseEventXml(xml) {
  const events = [];
  const blocks = String(xml || '').match(/<Event\b[\s\S]*?<\/Event>/g) || [];
  for (const block of blocks) {
    const provider = /<Provider\b[^>]*\bName=(['"])([^'"]+)\1/.exec(block)?.[2] || '';
    const idText = /<EventID\b[^>]*>\s*(\d+)\s*<\/EventID>/.exec(block)?.[1];
    const timeText = /<TimeCreated\b[^>]*\bSystemTime=(['"])([^'"]+)\1/.exec(block)?.[2];
    const time = timeText ? Date.parse(timeText) : NaN;
    if (!provider || idText === undefined || !Number.isFinite(time)) continue;
    events.push({ provider, id: Number(idText), time });
  }
  return events;
}

function matchesGpuHangEvent(event) {
  const provider = String(event?.provider || '').toLowerCase();
  const rule = GPU_HANG_EVENTS.find(item => item.provider.toLowerCase() === provider);
  return !!rule && rule.ids.includes(Number(event?.id));
}

function findRecentGpuHangEvents(events, { now = Date.now(), windowMs = GPU_HANG_WINDOW_MS } = {}) {
  const earliest = now - windowMs;
  return (Array.isArray(events) ? events : [])
    .filter(event => matchesGpuHangEvent(event) && Number.isFinite(event.time)
      && event.time >= earliest && event.time <= now + 60000)
    .sort((a, b) => b.time - a.time);
}

function decideGpuSafeMode({ settings, events = [], now = Date.now(), windowMs = GPU_HANG_WINDOW_MS } = {}) {
  const source = settings && typeof settings === 'object' ? settings : {};
  const explicit = source[GPU_SAFE_MODE_KEY];
  const recent = findRecentGpuHangEvents(events, { now, windowMs });
  if (explicit === true) return { safeMode: true, auto: false, reason: 'manual', events: recent };
  if (explicit === false) return { safeMode: false, auto: false, reason: 'disabled', events: recent };
  if (recent.length > 0) return { safeMode: true, auto: true, reason: 'driver-reset', events: recent };
  return { safeMode: false, auto: false, reason: 'default', events: recent };
}

function gpuEventQuery() {
  return "*[System[(Provider[@Name='nvlddmkm'] and EventID=14) or (Provider[@Name='Display'] and EventID=4101)]]";
}

/**
 * 同步查询 Windows 系统日志中的近期显卡驱动异常。
 * 仅用于打包版启动早期（此时尚未 ready，无法等待异步查询）；超时或失败按无事件处理。
 */
function scanWindowsGpuHangEventsSync({
  platform = process.platform, now = Date.now(), windowMs = GPU_HANG_WINDOW_MS,
  timeoutMs = 1500, execFileSyncImpl = execFileSync, env = process.env,
} = {}) {
  if (platform !== 'win32') return [];
  const executable = path.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'wevtutil.exe');
  try {
    const output = execFileSyncImpl(executable, [
      'qe', 'System', `/q:${gpuEventQuery()}`, '/rd:true', '/c:10', '/f:xml',
    ], {
      timeout: timeoutMs, windowsHide: true, encoding: 'utf8', maxBuffer: 512 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return findRecentGpuHangEvents(parseEventXml(output), { now, windowMs });
  } catch (_) {
    return [];
  }
}

function h264EncoderCandidates({ platform = process.platform, available = [], safeMode = false } = {}) {
  const names = new Set(Array.isArray(available) ? available : []);
  const ordered = safeMode
    ? ['libx264']
    : platform === 'darwin'
      ? ['h264_videotoolbox', 'libx264']
      : ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_mf', 'libx264'];
  const candidates = ordered.filter(name => names.has(name));
  if (!candidates.includes('libx264')) candidates.push('libx264');
  return candidates;
}

module.exports = {
  GPU_SAFE_MODE_KEY,
  GPU_SAFE_MODE_AUTO_KEY,
  GPU_HANG_WINDOW_MS,
  GPU_HANG_EVENTS,
  gpuLaunchPolicy,
  applyGpuLaunchPolicy,
  readSettingsFile,
  parseEventXml,
  matchesGpuHangEvent,
  findRecentGpuHangEvents,
  decideGpuSafeMode,
  gpuEventQuery,
  scanWindowsGpuHangEventsSync,
  h264EncoderCandidates,
};
