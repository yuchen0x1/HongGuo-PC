/**
 * main.js - 红果短剧 6.2 下载器（独立版）主进程
 *
 * 功能：
 *   1. 红果短剧解析（分享链接 / series_id -> 全剧集列表）
 *   2. 批量提交下载任务到下载队列
 *   3. 并发下载：流式下载播放直链 -> spade_a 派生 AES Key -> CENC-AES-CTR 解密 -> 输出 mp4
 *   4. 下载管理：进度推送、暂停/取消、重试、删除、打开所在文件夹
 *   5. 设置：下载目录、命名规则、并发数（JSON 文件持久化）
 */
const { app, BrowserWindow, BaseWindow, View, WebContentsView, globalShortcut, ipcMain: rawIpcMain, dialog, shell, session, protocol, Menu, Notification, Tray, nativeImage, screen, safeStorage, autoUpdater: electronAutoUpdater } = require('electron');
const path = require('path');
const IS_PREVIEW = require('./package.json').name === 'hongguo-experience-preview';
if (IS_PREVIEW) {
  app.setName('红果短剧预览');
  if (!app.commandLine.hasSwitch('user-data-dir')) {
    app.setPath('userData', path.join(app.getPath('appData'), 'hongguo-experience-preview'));
  }
}
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();
else app.on('second-instance', () => app.emit('activate'));
// Windows 便携版：资料跟随程序目录，移动程序时一起带走。
// 迁移必须发生在取得单实例锁之后，避免同一便携目录的两个进程互相清理临时文件。
const { applyPortableDataDir, getPortableDirectory } = require('./src/native/portable-data');
let portableConfig = { mode: 'default', dir: '', reason: '', copied: [],
  portableDir: getPortableDirectory({ env: process.env, platform: process.platform, execPath: process.execPath }) };
if (hasSingleInstanceLock && !IS_PREVIEW && app.commandLine.hasSwitch?.('user-data-dir') !== true) {
  try {
    // 浏览器会话数据也跟随程序目录；applyPortableDataDir 同时设置
    // userData 与 sessionData，失败时把原因留在 portableConfig.reason。
    portableConfig = applyPortableDataDir({ app, defaultUserData: app.getPath('userData'), execPath: process.execPath });
    if (portableConfig.copied?.length) console.log('[Config] 已迁移便携版资料:', portableConfig.copied.join(', '));
    if (portableConfig.reason) console.warn('[Config]', portableConfig.reason);
  } catch (error) {
    console.warn('[Config] 便携版资料目录不可用:', error.message);
  }
}
const fs = require('fs');
const fsp = require('fs/promises');
const axios = require('axios');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { randomUUID, createHash } = require('node:crypto');

const hongguo = require('./src/native/hongguo');
const { safeCode, sanitizePlaybackDiagnostics, updatePlaybackRoute, playbackFailureMessage } = require('./src/native/playback-diagnostics');
const { classifyPlaybackError, playbackRecoveryPolicy } = require('./src/native/playback-errors');
const { isMediaExpired } = require('./src/native/media-url-manager');
const { normalizeDownloadQuality, meetsDownloadQuality } = require('./src/native/download-quality');
const { compatibleCoverUrl } = require('./src/native/cover-url');
const { downloadErrorDetails } = require('./src/native/download-error');
const { decryptInWorker } = require('./src/native/decrypt-worker.cjs');
const store = require('./src/store');
const watchHistory = require('./src/native/watch-history');
const { createAccountService, safeMessage: accountSafeMessage } = require('./src/native/account-session');
const seriesSearch = require('./src/native/series-search');
const { searchHongguo } = require('./src/native/hongguo-search');
const { fitWindowBounds, getWindowScale, saveWindowZoom, restoreMainWindowBounds, rememberMainWindowBounds } = require('./src/native/window-layout');
const { resolveCloseAction } = require('./src/native/close-to-tray');
const { createEpisodePanelController } = require('./src/native/episode-panel');
const { availableRelease } = require('./src/native/app-update');
const { buildDiagnostics } = require('./src/native/diagnostics');
const { parseExternalUrl } = require('./src/native/external-links');
const { createReleaseNotesService } = require('./src/native/release-notes');
const { summarizeDownloadQueue } = require('./src/native/download-queue-health');
const { fetchPublicDetails } = require('./src/native/public-details');
const { fetchEpisodeComments } = require('./src/native/episode-comments');
const { fetchDanmaku, setDeviceIdentityFile } = require('./src/native/danmaku');
const { exportSeriesText } = require('./src/native/text-export');
const { prepareNasExport, inspectNasEpisode, copyNasEpisode, nasEpisodeFilename, checkNasDirectory } = require('./src/native/nas-export');
const { getTrustedDevServerUrl } = require('./src/native/dev-server-url');
// 只有未打包、且由本地开发启动器提供的 loopback URL 才能启用开发渲染器。
// 打包版即使继承了同名环境变量，也必须回退到内置 file:// 页面。
const devServerUrl = getTrustedDevServerUrl(process.env.VITE_DEV_SERVER_URL, app.isPackaged !== false);
const mediaAccess = require('./src/native/media-access').createMediaAccess(devServerUrl);
const rendererSecurity = require('./src/native/renderer-security').createRendererSecurity(
  path.join(__dirname, 'dist-react', 'index.html'), devServerUrl);
const attachFloatingPlayerWindow = require('./src/native/floating-player-window');
const APP_VERSION = app.getVersion() || '1.0.0';
hongguo.getPlaybackManager?.().setAccountSession(getAccountService);

const APP_TITLE = IS_PREVIEW ? '红果短剧预览' : '红果短剧';
const { createStealthController } = require('./src/native/stealth-window');
const { createBossKeyController } = require('./src/native/boss-key');

const casting = require('./src/native/casting').createCastingService();
const castFileRefs = new Map();
const localFileReaders = new Map();
let castBusy = false;
let mainWindow = null;
let appUpdateInstaller = null;
let appUpdater = null;
let updateDownloadGeneration = 0;
let pendingUpdateOperations = 0;
let quitCleanup = null;
let quitReady = false;
let updateInstallPreparing = false;
// 关闭按钮默认收进托盘：tray 持有托盘图标，isQuitting 标记真正退出（允许窗口销毁）。
let tray = null;
let isQuitting = false;
let trayBalloonShown = false;
let mergeTempCleanup = null;
const MAINTENANCE_CHANNELS = new Set(['delete-task', 'delete-tasks', 'delete-series-files', 'delete-episode-file',
  'cleanup-watched-episode', 'delete-all-downloaded', 'clear-series-playback-cache', 'forget-series', 'clear-online-cache', 'clear-compat-cache']);
const UPDATE_BLOCKED_CHANNELS = new Set(['hongguo-download-batch', 'download-single-episode', 'download-series-to-nas', 'retry-task', 'retry-tasks', 'resume-all', 'merge-series', 'transcode-for-playback', 'prepare-online-play', 'test-playback-connection', 'check-playback-account', 'export-playback-diagnostics', 'start-casting', 'save-settings', 'set-boss-key', ...MAINTENANCE_CHANNELS]);
const ipcMain = {
  handle(channel, handler) {
    rawIpcMain.handle(channel, async (event, ...args) => {
      if (!rendererSecurity.isTrustedSender(event, mainWindow)) throw new Error('窗口请求无效');
      if (quitCleanup) return { success: false, error: '正在退出，请等待清理完成。' };
      if (appUpdateInstaller?.getState().status === 'installing' && UPDATE_BLOCKED_CHANNELS.has(channel)) {
        return { success: false, error: '正在安装更新，请等待应用重新启动。' };
      }
      const blocksUpdate = UPDATE_BLOCKED_CHANNELS.has(channel);
      if (blocksUpdate) pendingUpdateOperations++;
      try {
        const operation = handler(event, ...args);
        return await (MAINTENANCE_CHANNELS.has(channel) ? trackMaintenance(operation) : operation);
      }
      finally { if (blocksUpdate) pendingUpdateOperations--; }
    });
  },
};
let storageError = null;
store.setErrorHandler?.(payload => {
  storageError = payload;
  sendToRenderer('storage-error', payload);
});

// ===== 视频解码兼容性 =====
// 平台视频是 HEVC(bytevc1)，Chromium 在 Windows 上只能靠硬件解码 HEVC。
// 若显卡不支持、或被 Chromium 的 GPU 黑名单挡掉，就会出现「黑屏但有声音」。
// 这里主动开启平台 HEVC 解码并放宽黑名单，能救回相当一部分机器；
// 仍然不行的，由「兼容模式转码」兜底（见 transcodeForPlayback）。
//
// GPU 安全模式（见 src/native/gpu-safety.js）：显卡驱动异常会触发 nvlddmkm
// Event 14 / 系统 TDR，表现为画面冻结但声音继续。此时必须避免继续驱动 GPU：
// 关闭硬件加速、不再强制 HEVC 硬解/忽略黑名单，并强制兼容转码只用 libx264。
const gpuSafety = require('./src/native/gpu-safety');
function loadLaunchGpuSafety() {
  let savedSettings = null;
  try {
    if (typeof app.getPath === 'function') {
      savedSettings = gpuSafety.readSettingsFile(path.join(app.getPath('userData'), 'data.json'));
    }
  } catch (_) { savedSettings = null; }
  let events = [];
  // 仅打包后的 Windows 资料且用户从未选择过该开关时自动检测；新资料（无 data.json）
  // 不检测，避免把其他程序的显卡事件算到本应用。查询限时 1.5 秒，失败按无事件处理。
  if (savedSettings && !Object.prototype.hasOwnProperty.call(savedSettings, gpuSafety.GPU_SAFE_MODE_KEY)
    && app.isPackaged === true && process.platform === 'win32') {
    try { events = gpuSafety.scanWindowsGpuHangEventsSync({ timeoutMs: 1500 }); } catch (_) { events = []; }
  }
  return gpuSafety.decideGpuSafeMode({ settings: savedSettings || {}, events });
}
let gpuLaunch = { safeMode: false, auto: false, reason: 'default', events: [] };
try { gpuLaunch = loadLaunchGpuSafety(); }
catch (error) { console.warn('[GPU] 安全模式检测失败，按默认配置启动:', error.message); }
gpuSafety.applyGpuLaunchPolicy(app, gpuLaunch.safeMode);
if (gpuLaunch.safeMode) console.log(`[GPU] 已启用 GPU 安全模式（${gpuLaunch.reason}）`);


// ===== 在线播放：自定义流协议（内存缓存 + Range 支持）=====
// 明文片源按播放器 Range 请求直接流式供给；加密片源仍先下载解密。
// CDN 地址只在主进程保存，渲染器使用随机会话地址。
const STREAM_SCHEME = 'hongguo-stream';
// 本地已下载文件的播放协议。
// 不能在开发模式下直接用 file:// —— 渲染页面来自 http://localhost:5173，
// Chromium 会以「Not allowed to load local resource」拒绝（表现为播放器黑屏、0:00）。
// 因此改由主进程用 Node 读文件并通过自定义协议供给，带 Range 支持以便拖动进度。
//
// 注意：这两个 scheme 刻意不开 bypassCSP —— 视频能否加载由 index.html 的 CSP 白名单
// 决定（media-src / connect-src 必须显式列出 hongguo-stream: 与 hongguo-local:）。
// 用 bypassCSP 绕开自家 CSP 会白白丢掉一层防护，属于掩盖配置疏漏，不要再加回来。
const LOCAL_SCHEME = 'hongguo-local';
protocol.registerSchemesAsPrivileged([
  {
    scheme: STREAM_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
  {
    scheme: LOCAL_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
]);

/** vid -> { buffer, size, lastUsed, seriesId, vidIndex } */
const onlineCache = new Map();
const ONLINE_MAX_BYTES = 300 * 1024 * 1024; // 单集整块读取及缓存淘汰预算，不是进程总内存上限
const onlinePreparing = new Map(); // vid -> shared preparation + abort controller
const onlineWork = new Set(); // Includes canceled work until its resource cleanup finishes.

function trackOnlineWork(controller, promise) {
  const job = { controller, promise };
  onlineWork.add(job);
  return promise.finally(() => onlineWork.delete(job));
}
const onlineSessions = new Map(); // opaque stream ID -> playback lifetime
const playbackStateReporter = require('./src/native/playback-state-reporter').createPlaybackStateReporter({
  sessions: onlineSessions, diagnostics: hongguo.playbackDiagnostics,
});
function foregroundPlaybackRequestId(matches) {
  for (const session of onlineSessions.values()) {
    if (hongguo.playbackDiagnostics?.isForeground?.(session.requestId) && matches(session)) return session.requestId;
  }
  return '';
}

function onlineCacheTotal() {
  let t = 0;
  for (const e of onlineCache.values()) t += e.size;
  return t;
}

function trimOnlineCache() {
  let total = onlineCacheTotal();
  while (total > ONLINE_MAX_BYTES && onlineCache.size > 1) {
    let oldestKey = null;
    let oldest = Infinity;
    for (const [k, e] of onlineCache) {
      if (e.lastUsed < oldest) { oldest = e.lastUsed; oldestKey = k; }
    }
    if (!oldestKey) break;
    total -= onlineCache.get(oldestKey).size;
    deleteOnlineCacheEntry(oldestKey);
  }
}

function releaseOnlineSession(id) {
  const session = onlineSessions.get(id);
  if (!session) return;
  onlineSessions.delete(id);
  disposeOnlineDisk(session.entry);
  for (const controller of session.requests) controller.abort();
  const pending = session.job;
  if (pending && ![...onlineSessions.values()].some(s => s.job === pending)) {
    pending.controller.abort();
    if (onlinePreparing.get(session.cacheKey || session.vid) === pending) onlinePreparing.delete(session.cacheKey || session.vid);
  }
}

function clearOnlineCache() {
  for (const id of [...onlineSessions.keys()]) releaseOnlineSession(id);
  for (const key of [...onlineCache.keys()]) deleteOnlineCacheEntry(key);
}




function disposeOnlineDisk(entry) {
  if (!entry?.disk || entry.disk.readers || [...onlineCache.values()].some(e => e.disk === entry.disk)
    || [...onlineSessions.values()].some(s => s.entry?.disk === entry.disk)) return;
  try { fs.rmSync(entry.disk.directory, { recursive:true, force:true }); } catch (_) {}
}
function deleteOnlineCacheEntry(key) {
  const entry = onlineCache.get(key); onlineCache.delete(key); disposeOnlineDisk(entry);
}
function checkCustomAccess(vid) {
  const id = String(vid || '');
  if (id.startsWith('custom:')) require('./src/native/custom-source').assertEnabled(id);
}
async function prepareHlsFile(playInfo, output, options = {}) {
  try { return await require('./src/native/hls-media').remuxHls({ url:playInfo.url, output, ffmpeg:resolveFfmpeg('ffmpeg'),
    headers:{ ...(playInfo.userAgent ? {'User-Agent':playInfo.userAgent} : {}), ...(playInfo.referer ? {Referer:playInfo.referer} : {}) },
    ...options, checkAccess:() => checkCustomAccess(playInfo.vid) }); }
  catch (error) {
    checkCustomAccess(playInfo.vid);
    error.stage ||= 'media';
    const status = Number(error.mediaStatus || error.status || error.response?.status);
    error.faultCode ||= classifyPlaybackError(error, { stage: error.stage, expiresAt: playInfo.expiresAt || 0 });
    const refused = [401, 403, 429].includes(status) && error.faultCode !== 'MEDIA_URL_EXPIRED';
    if (refused) {
      error.mediaRetryable = false;
    } else if (!options.signal?.aborted && !options.cancelToken?.reason) error.mediaRetryable = true;
    throw error;
  }
}

// ===== 下载任务管理 =====
let downloadTasks = [];
let downloadQueue = [];
let activeDownloads = 0;
const runningDownloads = new Set();
const runningDownloadPaths = new Set();
const downloadRuns = new Map();
let MAX_CONCURRENT_DOWNLOADS = 3;

// File paths are user supplied and may differ only by case or a trailing
// separator. Use one key for queue de-duplication while keeping the original
// path for actual I/O (important for NAS and non-Windows platforms).
function normalizePathKey(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  let key = path.resolve(value);
  key = key.replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? key.toLowerCase() : key;
}

// ===== 设置 =====
function getDefaultSettings() {
  return {
    root: IS_PREVIEW ? path.join(app.getPath('userData'), 'downloads') : app.getPath('downloads'),
    // 文件命名模板：可用变量 剧名(series_title) 集数(vid_index) 标题(ep_title)
    name_format: '剧名 集数',
    max_concurrent: 3,
    ui_zoom: 1,
    download_quality: 'auto',
    download_metadata: false,
    custom_sources: [],
    // 看完一集后自动删除本地文件（边看边清，避免占用磁盘）
    auto_delete_watched: false,
    // 兼容模式：本机无法解码 HEVC 时自动转码为 H.264（解决「黑屏有声」）
    compat_mode: true,
    cache_next_episode: true,
    picture_in_picture_mode: 'custom',
    app_updates_enabled: !IS_PREVIEW,
    watch_updates_enabled: true,
    watch_sequels_enabled: true,
    watch_notifications_enabled: false,
    // 实验：红果 App 搜索优先；失败/空结果自动回退官网 API。
    search_app_enabled: false,
    // ===== 网络代理 =====
    // proxy_enabled: 是否启用代理（关闭时忽略系统代理，直连）
    // proxy_mode:    system=跟随系统/环境变量 · custom=手动指定 · direct=强制直连
    proxy_enabled: false,
    proxy_mode: 'system',
    proxy_host: '127.0.0.1',
    proxy_port: 7890,
    proxy_username: '',
    proxy_password: '',
    // 点关闭按钮时收进系统托盘后台运行（下载不中断），而非直接退出。
    close_to_tray: true,
  };
}

// 启动时记下系统/终端原来的代理。之后 direct/custom 会改写这些变量，
// 「跟随系统」必须读这份快照，否则会把上一次的直连或手动代理当成系统代理。
const PROXY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy'];
const originalProxyEnv = Object.fromEntries(PROXY_ENV_KEYS.map((key) => [key, process.env[key]]));
let activeProxyAuth = null;
const sessionProxyConfigs = new WeakMap();
let proxyApplyVersion = 0;
let desiredProxyConfig = null;

// axios 内置的 proxyFromEnv 直接读 process.env，没有 env 参数；按相同规则解析启动快照，测试与真实实现逐例对照。
function snapshotProxyUrl(targetUrl = 'https://www.baidu.com') {
  let target;
  try { target = new URL(targetUrl); } catch (_) { return null; }
  if (!target.host) return null;
  const protocol = target.protocol.split(':', 1)[0];
  const hostname = target.host.replace(/:\d*$/, '');
  const port = parseInt(target.port) || { ftp: 21, gopher: 70, http: 80, https: 443, ws: 80, wss: 443 }[protocol] || 0;
  const env = key => originalProxyEnv[key.toLowerCase()] || originalProxyEnv[key.toUpperCase()] || '';
  const bypass = env('no_proxy').toLowerCase();
  if (bypass === '*') return null;
  if (bypass && bypass.split(/[,\s]/).some(entry => {
    if (!entry) return false;
    const match = entry.match(/^(.+):(\d+)$/);
    const host = match ? match[1] : entry;
    const bypassPort = match ? parseInt(match[2]) : 0;
    if (bypassPort && bypassPort !== port) return false;
    if (!/^[.*]/.test(host)) return hostname === host;
    return hostname.endsWith(host.startsWith('*') ? host.slice(1) : host);
  })) return null;
  const proxy = env(protocol + '_proxy') || env('all_proxy');
  return proxy ? (proxy.includes('://') ? proxy : `${protocol}://${proxy}`) : null;
}

function normalizeProxySettings(settings) {
  const copy = { ...settings };
  const host = String(copy.proxy_host || '').trim();
  if (!host.includes('@')) return copy;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(host) ? host : `http://${host}`);
    if (url.username || url.password) {
      copy.proxy_username = decodeURIComponent(url.username);
      copy.proxy_password = decodeURIComponent(url.password);
      copy.proxy_host = host.replace(/^((?:[a-z][a-z0-9+.-]*:\/\/)?)[^/]*@/i, '$1');
    }
  } catch (_) {
    // 无效地址也不能把 userinfo 原样返回给页面。
    copy.proxy_host = host.replace(/^((?:[a-z][a-z0-9+.-]*:\/\/)?)[^/]*@/i, '$1');
  }
  return copy;
}

/**
 * 计算当前生效的代理 URL。
 * 返回 { mode, url }：
 *   mode='direct'  直连
 *   mode='system'  API/下载按启动环境解析（url 为 HTTPS 测试目标的路由）；浏览器跟随系统
 *   mode='custom'  手动指定
 */
function resolveProxyConfig(settings) {
  const s = settings || {};
  if (s.proxy_enabled !== true) {
    return { mode: 'direct', url: null };
  }
  const mode = s.proxy_mode || 'system';
  if (mode === 'direct') {
    return { mode: 'direct', url: null };
  }
  if (mode === 'custom') {
    const host = String(s.proxy_host || '').trim();
    const port = String(s.proxy_port || '').trim();
    if (!host) return { mode: 'custom', url: null };
    // URL 组件避免粘贴完整地址后重复追加端口或 IPv6 方括号。
    try {
      const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(host) ? host : `http://${host}`);
      if (!port && !/:\d+\/?$/.test(host)) return { mode: 'custom', url: null };
      if (port) {
        if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) return { mode: 'custom', url: null };
        url.port = port;
      }
      if (String(s.proxy_username || '').trim()) {
        url.username = encodeURIComponent(String(s.proxy_username).trim());
        url.password = encodeURIComponent(String(s.proxy_password || ''));
      }
      return { mode: 'custom', url: url.toString().replace(/\/$/, '') };
    } catch (_) { return { mode: 'custom', url: null }; }
  }
  // system：以启动时的环境变量为准，不读已经被本进程改写过的值
  return { mode: 'system', url: snapshotProxyUrl() };
}

function publicProxyUrl(value) {
  if (!value) return null;
  try { const url = new URL(value); url.username = ''; url.password = ''; return url.toString(); }
  catch (_) { return '(代理地址已隐藏)'; }
}

function publicProxyError(message, settings, resolved) {
  let text = String(message || '代理连接失败').replace(/([a-z]+:\/\/)[^\s/]*@/gi, '$1[认证已隐藏]@');
  for (const secret of [settings.proxy_username, settings.proxy_password, resolved.url]) {
    if (secret) for (const value of new Set([String(secret), encodeURIComponent(String(secret))])) text = text.split(value).join('[已隐藏]');
  }
  return text;
}

/**
 * 把代理写进环境变量供 axios 内置的 proxyFromEnv 读取（兜底无显式 proxy 的请求），
 * 自定义模式还会通过 customProxyAxiosOption 传显式 proxy 配置以保留原始认证字符。
 */
function applyProxyToEnv(resolved) {
  for (const key of PROXY_ENV_KEYS) {
    if (resolved.mode === 'system') {
      if (originalProxyEnv[key] !== undefined) process.env[key] = originalProxyEnv[key];
      else delete process.env[key];
    } else if (resolved.mode === 'custom' && resolved.url && key.toLowerCase() !== 'no_proxy') {
      process.env[key] = resolved.url;
    } else {
      delete process.env[key];
    }
  }
}

// Chromium 的 proxyRules 会忽略 URL 里的账号密码；窗口请求改由 login 事件提供认证。
function proxyRuleForSession(resolved) {
  let url;
  try { url = new URL(resolved.url); } catch (_) { return null; }
  const protocol = (url.protocol || 'http:').replace(/:$/, '').toLowerCase();
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const hostname = host.includes(':') ? `[${host}]` : host;
  if (!hostname) return null;
  const port = url.port;
  return {
    rule: port ? `${protocol}://${hostname}:${port}` : `${protocol}://${hostname}`,
    auth: url.username ? {
      host,
      port: port ? Number(port) : (protocol === 'https' ? 443 : protocol.startsWith('socks') ? 1080 : 80),
      username: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password || ''),
    } : null,
  };
}

/** 窗口和更新器使用不同 Session，代理规则必须分别应用。 */
async function applyProxyToSession(resolved, sessions = [session.defaultSession], version = proxyApplyVersion) {
  let auth = null;
  let config = { mode: resolved.mode === 'direct' ? 'direct' : 'system' };
  if (resolved.mode === 'custom' && resolved.url) {
    const built = proxyRuleForSession(resolved);
    if (!built) throw new Error('代理地址无效');
    auth = built.auth;
    config = { mode: 'fixed_servers', proxyRules: built.rule };
  }
  const key = JSON.stringify([config, auth]);
  await Promise.all(sessions.filter(Boolean).map(async ses => {
    if (sessionProxyConfigs.get(ses) !== key) {
      await ses.setProxy(config);
      await ses.clearAuthCache?.();
      await ses.closeAllConnections?.();
    }
    if (version !== proxyApplyVersion) {
      // Electron cannot cancel setProxy; a late completion must restore the newest choice.
      sessionProxyConfigs.delete(ses);
      await applyProxyToSession(desiredProxyConfig, [ses], proxyApplyVersion);
      throw new Error('代理设置已被更新');
    }
    sessionProxyConfigs.set(ses, key);
  }));
  if (version === proxyApplyVersion) activeProxyAuth = auth;
}

function matchesProxyAuth(authInfo) {
  if (!authInfo?.isProxy || !activeProxyAuth) return false;
  const host = String(authInfo.host || '').replace(/^\[|\]$/g, '').toLowerCase();
  return host === activeProxyAuth.host && Number(authInfo.port) === activeProxyAuth.port;
}

app.on('login', (event, _webContents, _details, authInfo, callback) => {
  if (!matchesProxyAuth(authInfo)) return;
  event.preventDefault();
  callback(activeProxyAuth.username, activeProxyAuth.password);
});

/** 统一入口：设置变化或启动时调用 */
async function applyProxySettings(settings) {
  const resolved = resolveProxyConfig(settings);
  const version = ++proxyApplyVersion;
  desiredProxyConfig = resolved;
  try { await applyProxyToSession(resolved, undefined, version); }
  catch (_) { throw new Error('设置网络代理失败，请重试。'); }
  if (version !== proxyApplyVersion) throw new Error('代理设置已被更新');
  applyProxyToEnv(resolved);
  console.log(`[Proxy] mode=${resolved.mode}`);
  return resolved;
}

/** 保存前校验代理草稿，避免坏配置先落盘、下次启动才发现。 */
function validateProxyDraft(settings) {
  const s = settings || {};
  if (s.proxy_enabled !== true) return;
  const mode = s.proxy_mode || 'system';
  if (!['system', 'custom', 'direct'].includes(mode)) throw new Error('不支持的代理模式');
  if (mode !== 'custom') return;
  const resolved = resolveProxyConfig(s);
  if (!resolved.url) throw new Error('请填写完整的代理地址与端口');
  let url;
  try { url = new URL(resolved.url); } catch (_) { throw new Error('代理地址格式无效'); }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('仅支持 HTTP、HTTPS 代理；SOCKS 代理请填写同一代理软件的 HTTP 或混合端口');
  }
  if (!url.hostname) throw new Error('代理地址格式无效');
  if (!proxyRuleForSession(resolved)) throw new Error('代理地址无法用于系统网络设置');
}

/**
 * axios 的环境代理分支直接取 URL 中百分号编码后的 username/password 生成 Basic 认证，
 * 含 @、%、: 或中文的密码会变成编码串导致 407（测试路由手动解码却正常）。
 * 给自定义代理生成显式 axios proxy 配置（原始字符 auth），保证测试与业务请求一致。
 */
function axiosProxyOptionFromUrl(value) {
  if (!value) return false;
  const url = new URL(value);
  const option = {
    protocol: url.protocol.replace(':', ''),
    host: url.hostname,
    port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80),
  };
  if (url.username || url.password) {
    let username = url.username, password = url.password || '';
    try { username = decodeURIComponent(username); password = decodeURIComponent(password); } catch (_) {}
    option.auth = { username, password };
  }
  return option;
}

function customProxyAxiosOption(resolved = desiredProxyConfig) {
  if (resolved?.mode !== 'custom' || !resolved.url) return null;
  try {
    const option = axiosProxyOptionFromUrl(resolved.url);
    if (!option || !['http', 'https'].includes(option.protocol)) return null;
    return option;
  } catch (_) { return null; }
}

// 所有业务模块共用 require('axios') 默认实例；只接管未显式指定 proxy 的 http(s) 请求，
// 尊重调用方的 proxy: false（如可信 DNS 防护）或自定义 proxy。
if (axios.interceptors?.request?.use) {
  axios.interceptors.request.use((config) => {
    const customProxy = customProxyAxiosOption();
    if (!customProxy || config.proxy !== undefined) return config;
    const baseURL = config.baseURL || '';
    const rawUrl = String(config.url || '');
    const scheme = rawUrl.match(/^([a-z][a-z0-9+.-]*):/i)?.[1]?.toLowerCase() || baseURL.match(/^([a-z][a-z0-9+.-]*):/i)?.[1]?.toLowerCase();
    if (scheme && scheme !== 'http' && scheme !== 'https') return config;
    return { ...config, proxy: customProxy };
  });
}

function applyProxyWithTimeout(settings, timeoutMs) {
  let timer;
  return Promise.race([
    applyProxySettings(settings),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('代理启动超时')), timeoutMs); }),
  ]).finally(() => clearTimeout(timer));
}

/** 启动时先尝试已保存代理；坏配置临时直连，保证窗口能打开让用户修复。 */
async function applyProxyForStartup(settings) {
  try {
    validateProxyDraft(settings);
    await applyProxyWithTimeout(settings, 15000);
    return { fallback: false, reason: '', fallbackError: '' };
  } catch (error) {
    let fallbackError = '';
    try { await applyProxyWithTimeout({ ...settings, proxy_enabled: false, proxy_mode: 'direct' }, 5000); }
    catch (fallback) { fallbackError = fallback.message; }
    return { fallback: true, reason: error.message, fallbackError };
  }
}

function getCurrentSettings() {
  const saved = store.getSettings() || {};
  const merged = { ...getDefaultSettings(), ...saved };
  // 保证并发数合法
  const mc = parseInt(merged.max_concurrent, 10);
  MAX_CONCURRENT_DOWNLOADS = Number.isInteger(mc) && mc >= 1 && mc <= 10 ? mc : 3;
  return normalizeProxySettings({ ...merged, max_concurrent: MAX_CONCURRENT_DOWNLOADS });
}

// 净化文件夹/文件名称（移除非法字符、结尾的点和空格、Windows 保留名）
function sanitizeFolderName(name) {
  let cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/^ +/, '');
  // 先按码位截断，避免把 emoji 切成半个；再去掉结尾的点或空格。
  const chars = Array.from(cleaned);
  if (chars.length > 80) cleaned = chars.slice(0, 80).join('');
  cleaned = cleaned.replace(/[. ]+$/g, '');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(cleaned)) {
    cleaned = `_${cleaned}`.replace(/[. ]+$/g, '');
  }
  return cleaned;
}

// 按命名模板渲染文件名，返回 名称(不含扩展名) 或 null
function renderName(format, seriesTitle, vidIndex, epTitle) {
  const fmt = String(format || '').trim();
  if (!fmt) return null;
  const vars = {
    'series_title': String(seriesTitle || '').trim(),
    'vid_index': String(vidIndex).padStart(3, '0'),
    'ep_title': String(epTitle || '').trim(),
  };
  const zhMap = {
    '剧名': 'series_title',
    '集数': 'vid_index',
    '标题': 'ep_title',
  };
  const zhRe = /剧名|集数|标题/g;
  let name = fmt
    .replace(zhRe, (w) => zhMap[w] || w)
    .replace(/([A-Za-z]+(?:_[A-Za-z]+)*)/g, (tok) => (vars[tok] !== undefined ? (vars[tok] || '') : tok));
  name = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim();
  return name || null;
}

// ===== 加载/保存下载任务 =====
function loadDownloadTasks() {
  const saved = store.getTasks() || [];
  saved.sort((a, b) => (b.startTime || 0) - (a.startTime || 0));
  downloadTasks = saved.map((task) => {
    const inProgress = task.status === 'downloading' || task.status === 'pending';
    return {
      ...task,
      status: inProgress ? 'failed' : task.status,
      error: inProgress ? '应用关闭时任务中断' : task.error,
      qualityNotice: task.status === 'completed' ? task.qualityNotice || '' : '',
    };
  });
}

/**
 * 从已有下载任务回填短剧档案。
 * 用户可能在这功能上线前就已经下载了不少剧集，没有档案播放页就看不到它们。
 */
function rebuildSeriesRegistryFromTasks() {
  const groups = new Map();
  for (const t of downloadTasks) {
    const info = t.hongguoInfo;
    if (!info || !info.series_id) continue;
    const sid = String(info.series_id);
    if (!groups.has(sid)) {
      groups.set(sid, {
        series_id: sid,
        series_title: info.series_title || '未命名短剧',
        cover: compatibleCoverUrl((t.videoInfo && t.videoInfo.cover) || ''),
        episodes: new Map(),
      });
    }
    const g = groups.get(sid);
    const idx = Number(info.vid_index) || 0;
    if (!g.episodes.has(idx)) {
      g.episodes.set(idx, {
        vid: String(info.vid),
        vid_index: idx,
        title: info.ep_title || '',
        cover: compatibleCoverUrl((t.videoInfo && t.videoInfo.cover) || ''),
      });
    }
  }

  let added = 0;
  for (const g of groups.values()) {
    const existing = seriesRegistry.find((s) => String(s.series_id) === g.series_id);
    const list = Array.from(g.episodes.values()).sort((a, b) => a.vid_index - b.vid_index);
    if (!existing) {
      seriesRegistry.push({
        series_id: g.series_id,
        series_title: g.series_title,
        cover: g.cover,
        total: list.length,
        episodes: list,
        updatedAt: 0, // 回填的排在搜索/解析得到的后面
        dismissed: false,
      });
      added++;
    } else if (!existing.dismissed && (!existing.episodes || existing.episodes.length < list.length)) {
      // 档案里的分集不完整时，用任务里能凑出的补上
      existing.episodes = list;
      existing.total = list.length;
      added++;
    }
  }
  if (added > 0) {
    saveSeriesRegistry();
    console.log(`[Series] 从下载任务回填 ${added} 部短剧档案`);
  }
}

function saveDownloadTasks() {
  const serializable = downloadTasks.map((task) => {
    const { cancelSource, writer, ...rest } = task;
    return rest;
  });
  store.saveTasks(serializable);
  sendToRenderer('download-queue-changed', {});
}

/**
 * 下载流程收尾时的记录落盘：媒体结果已经确定，记录写失败不能反过来改写任务状态。
 * （磁盘满、目录只读、data.json 被占用时，旧实现会把「已下载完成」翻转成「失败」。）
 */
function persistDownloadTasksQuietly(stage) {
  try { saveDownloadTasks(); return true; }
  catch (error) {
    console.error(`[Download] ${stage}记录保存失败:`, error.message);
    try {
      sendToRenderer('storage-error', {
        error: '下载记录保存失败，请检查磁盘空间或目录权限；视频文件已保留，重启后可从磁盘重新扫描。',
      });
    } catch (_) {}
    return false;
  }
}

/** 重试/继续类操作在持久化失败时恢复任务字段与队列，避免未保存的任务随后被启动。 */
function snapshotQueueTasks(tasks) {
  return {
    previousQueue: [...downloadQueue],
    snapshots: tasks.map(task => ({ task, previous: { ...task } })),
  };
}

function restoreQueueTasks(snapshot) {
  for (const { task, previous } of snapshot.snapshots) {
    for (const key of Object.keys(task)) if (!(key in previous)) delete task[key];
    Object.assign(task, previous);
  }
  downloadQueue = snapshot.previousQueue;
  for (const { task } of snapshot.snapshots) {
    if (task.status === 'failed' && task.retryAt) armSourceRetry(task);
  }
  sendToRenderer('download-queue-changed', {});
}

// ===== 短剧档案（播放页据此列出完整分集）=====
let seriesRegistry = [];

function loadSeriesRegistry() {
  seriesRegistry = store.getSeries() || [];
  // Older builds persisted HEIC covers; normalize in place so history stops breaking
  // without detaching the entries the store hands us.
  for (const entry of seriesRegistry) {
    if (!entry || typeof entry !== 'object') continue;
    entry.cover = compatibleCoverUrl(entry.cover);
    if (Array.isArray(entry.episodes)) {
      for (const episode of entry.episodes) {
        if (episode && typeof episode === 'object') episode.cover = compatibleCoverUrl(episode.cover);
      }
    }
  }
}

function saveSeriesRegistry() {
  store.saveSeries(seriesRegistry);
}

/**
 * 登记/更新一部短剧。data 需含 series_id 与 episodes。
 * 较短响应保留已知分集，仅刷新对应分集的元数据；完整响应允许更新和新增分集。
 */
function upsertSeriesRegistry(data) {
  if (!data || !data.series_id || !Array.isArray(data.episodes) || data.episodes.length === 0) return;
  const sid = String(data.series_id);
  const idx = seriesRegistry.findIndex((s) => String(s.series_id) === sid);
  const entry = {
    series_id: sid,
    series_title: data.series_title || '未命名短剧',
    cover: compatibleCoverUrl(data.cover),
    total: data.episodes.length,
    web_accessible_episodes: data.web_accessible_episodes ?? null,
    episodes: data.episodes.map((e) => ({
      vid: String(e.vid),
      vid_index: e.vid_index || 0,
      title: e.title || '',
      cover: e.cover || '',
      web_available: e.web_available ?? null,
      locked: e.locked === true,
    })),
    updatedAt: Date.now(),
    dismissed: false, // 用户主动移除过；再次登记时自动恢复显示
    forgotten: false,
  };
  const existing = seriesRegistry[idx];
  if (existing?.episodes?.length > entry.episodes.length) {
    const freshById = new Map(entry.episodes.map(episode => [episode.vid, episode]));
    entry.episodes = existing.episodes.map(episode => {
      const fresh = freshById.get(String(episode.vid));
      return fresh && Number(fresh.vid_index) === Number(episode.vid_index) ? fresh : episode;
    });
    entry.total = entry.episodes.length;
  }
  if (idx === -1) seriesRegistry.unshift(entry);
  else seriesRegistry[idx] = { ...seriesRegistry[idx], ...entry, dismissed: false };
  saveSeriesRegistry();
  return seriesRegistry.find(item => String(item.series_id) === sid);
}

/** 剧库可见的短剧（过滤掉被用户移除的） */
function visibleSeries() {
  return seriesRegistry.filter((s) => !s.dismissed);
}

// ===== 下载队列调度 =====
// 说明：这里必须「立即返回」。早期实现写成 `await executeDownload(task)`，
// 会让一次调用只启动一个任务、并一直阻塞到该任务结束，
// 导致并发数恒为 1（无论 max_concurrent 设为多少）。
// 现在由 runTask 自行在结束时回调 pumpQueue，调度器只负责按并发上限派发。
function pumpQueue() {
  if (quitCleanup) return;
  downloadQueue = downloadQueue.filter(task => task.status === 'pending');
  for (const task of downloadQueue) repairTaskDestination(task);
  while (activeDownloads < MAX_CONCURRENT_DOWNLOADS) {
    const index = downloadQueue.findIndex(task => !runningDownloads.has(task.id) && !runningDownloadPaths.has(normalizePathKey(task.savePath)));
    if (index < 0) break;
    const [task] = downloadQueue.splice(index, 1);
    runningDownloads.add(task.id);
    runningDownloadPaths.add(normalizePathKey(task.savePath));
    activeDownloads++;
    downloadRuns.set(task.id, runTask(task));
  }
}

async function runTask(task) {
  const destination = task.savePath;
  try {
    await executeDownload(task);
  } catch (error) {
    const failure = downloadErrorDetails(error);
    console.error('[Download Queue] 下载失败:', failure);
    // executeDownload normally owns its error state, but dispatch failures (for
    // example a corrupt/unknown task type) can happen before a task-specific
    // handler is entered. Never leave such a task visibly pending forever.
    if (task.status === 'pending' || task.status === 'downloading') {
      task.status = 'failed';
      task.error = failure.message;
      task.endTime = Date.now();
      persistDownloadTasksQuietly('队列异常');
      sendToRenderer('download-failed', { id: task.id, error: task.error, retryAt: null, sourceRetries: 0, qualityNotice: '' });
    }
  } finally {
    activeDownloads--;
    runningDownloads.delete(task.id);
    runningDownloadPaths.delete(normalizePathKey(destination));
    downloadRuns.delete(task.id);
    pumpQueue();
  }
}

// 保留旧名，内部逻辑保持不变（多处调用点仍在用）
function processDownloadQueue() {
  pumpQueue();
}

/** 把等待中的任务重新排进队列（用于启动时自动续跑 / 一键启动） */
function enqueuePendingTasks() {
  const pending = downloadTasks.filter(
    (t) => t.status === 'pending' && !downloadQueue.some((q) => q.id === t.id)
  );
  for (const t of pending) downloadQueue.push(t);
  return pending.length;
}

// Give temporary source/transport failures a bounded recovery window.
const SOURCE_RETRY_DELAYS = [3, 8, 15].map(minutes => minutes * 60000);
const TRANSFER_RETRY_DELAYS = [10, 30, 60].map(seconds => seconds * 1000);
const sourceRetryTimers = new Map();

function sourceFailureIsTransient(error) {
  const sources = Array.isArray(error?.sources) ? error.sources : [];
  return sources.some(item =>
    (item.source === 'web' && /^HTTP_(?:404|410)$/.test(item.code))
    || /^(?:TIMEOUT|NETWORK_ERROR|HTTP_(?:408|5\d\d))$/.test(item.code));
}

function isDeferrableSourceError(task, error) {
  if (!/^\d{1,30}$/.test(String(task.hongguoInfo?.vid || ''))) return false;
  if (error?.code === 'EMPTY_RESPONSE') return false;
  if (error?.code === 'SOURCE_UNAVAILABLE') {
    const sources = Array.isArray(error.sources) ? error.sources : [];
    return !sources.some(item => item.code === 'SECURITY_BLOCKED') && sourceFailureIsTransient(error);
  }
  if (error?.mediaStatus === 408 || error?.mediaStatus >= 500 && error?.mediaStatus <= 599) return true;
  if (['ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'EPIPE', 'ERR_BAD_RESPONSE', 'ERR_STREAM_PREMATURE_CLOSE', 'EAI_AGAIN',
    'ENOTFOUND', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNREFUSED', 'ERR_NETWORK', 'MEDIA_TRANSFER_ERROR'].includes(error?.code)) return true;
  return [404, 410].includes(error?.mediaStatus) && normalizeDownloadQuality(task.downloadQuality) === 'auto';
}

function armSourceRetry(task) {
  clearTimeout(sourceRetryTimers.get(task.id));
  const at = task.retryAt;
  sourceRetryTimers.set(task.id, setTimeout(() => {
    sourceRetryTimers.delete(task.id);
    if (task.status !== 'failed' || task.retryAt !== at || !downloadTasks.includes(task)) return;
    repairTaskDestination(task);
    // Keep the plan durable while waiting for a free download slot.
    task.status = 'pending'; task.progress = 0; task.receivedBytes = 0; task.totalBytes = 0; task.cancelled = false;
    delete task.error;
    if (!downloadQueue.some((t) => t.id === task.id)) downloadQueue.push(task);
    try { saveDownloadTasks(); }
    catch (error) {
      // store reports storage-error; keep the plan for manual retry or the next launch.
      task.status = 'failed'; task.error = storageError?.error || error.message;
      delete task.retryAt;
      downloadQueue = downloadQueue.filter(t => t.id !== task.id);
      sendToRenderer('download-queue-changed', {});
      return;
    }
    sendToRenderer('download-queue-changed', {});
    pumpQueue();
  }, Math.max(1000, at - Date.now())));
}

/** Manual retry, pause and resume take over from any scheduled automatic retry. */
function clearSourceRetry(task) {
  clearTimeout(sourceRetryTimers.get(task.id));
  sourceRetryTimers.delete(task.id);
  delete task.retryAt;
  delete task.sourceRetries;
}

function cancelScheduledRetries(tasks) {
  let changed = false;
  for (const task of tasks) {
    if (task.status !== 'failed' || (!task.retryAt && !sourceRetryTimers.has(task.id))) continue;
    clearSourceRetry(task);
    const reason = String(task.error || '').replace(/ 将在 .*后自动重试（\d+\/\d+）。$/, '');
    task.error = `${reason ? reason + '；' : ''}已取消自动重试，请手动重试`;
    changed = true;
  }
  return changed;
}

/**
 * 一键暂停：取消进行中的任务、清空等待队列、把等待中的标记为已停止。
 * 返回被暂停的任务数。
 */
function pauseAllTasks() {
  const tasks = downloadTasks.filter(task => ['pending', 'downloading'].includes(task.status) || task.status === 'failed' && task.retryAt);
  const snapshot = snapshotQueueTasks(tasks);
  for (const task of tasks) {
    task.status = 'stopped'; task.error = '已手动暂停'; task.endTime = Date.now(); task.cancelled = true;
    delete task.retryAt; delete task.sourceRetries;
  }
  downloadQueue = [];
  try { saveDownloadTasks(); }
  catch (error) { restoreQueueTasks(snapshot); throw error; }
  for (const task of tasks) {
    clearSourceRetry(task);
    try { task.cancelSource?.cancel('用户一键暂停'); } catch (_) {}
    try { task.nasAbort?.abort(); } catch (_) {}
    try { task.writer?.destroy(); } catch (_) {}
    // 保留句柄：cancel() 只是发信号，run 仍可能在不可中断阶段（如网络盘写入）继续存活。
    // 提前 delete 会让随后的「删除任务 / 退出」再也无法中断它；由 run 的 finally 清理即可。
  }
  sendToRenderer('download-queue-changed', {});
  return tasks.length;
}

/**
 * 一键启动：把所有未完成（已停止 / 失败 / 等待中）的任务重新排队开跑。
 * 返回重新排队任务数。
 */
function resumeAllTasks() {
  let count = 0;
  const changed = downloadTasks.filter((task) => task.status === 'stopped' || task.status === 'failed' || task.status === 'pending'
    || (task.status === 'completed' && !hasCompleteTaskFile(task)));
  const snapshot = snapshotQueueTasks(changed);
  for (const task of changed) {
    clearSourceRetry(task);
    repairTaskDestination(task);
    task.status = 'pending';
    task.progress = 0;
    task.receivedBytes = 0;
    task.totalBytes = 0;
    task.cancelled = false;
    delete task.error;
    delete task.cancelSource;
    delete task.writer;

    if (!downloadQueue.some((t) => t.id === task.id)) downloadQueue.push(task);
    count++;
  }
  if (count > 0) {
    try { saveDownloadTasks(); }
    catch (error) { restoreQueueTasks(snapshot); throw error; }
    pumpQueue();
  }
  sendToRenderer('download-queue-changed', {});
  return count;
}

// ===== 下载分发 =====
async function executeDownload(task) {
  if (task.type === 'hongguo') {
    await executeHongguoDownload(task);
    return;
  }
  throw new Error('未知任务类型: ' + task.type);
}

// ===== 红果短剧下载 =====
function verifyDownloadDecode(file, cancelToken = null) {
  const ffmpeg = resolveFfmpeg('ffmpeg');
  if (!ffmpeg) return Promise.reject(Object.assign(new Error('视频解码校验工具不可用，请修复安装后重试'), { code: 'LOCAL_MEDIA_TOOL_ERROR' }));
  const { execFile } = require('child_process');
  return new Promise((resolve, reject) => {
    let settled = false, child;
    const abort = () => {
      if (settled) return;
      try { child?.kill(); } catch (_) {}
      finish(reject, Object.assign(new Error('已取消视频解码校验'), { code: 'ERR_CANCELED' }));
    };
    const cleanup = () => cancelToken?.unsubscribe?.(abort);
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      settle(value);
    };
    if (cancelToken?.reason) {
      finish(reject, Object.assign(new Error('已取消视频解码校验'), { code: 'ERR_CANCELED' }));
      return;
    }
    cancelToken?.subscribe?.(abort);
    child = execFile(ffmpeg, ['-v', 'error', '-xerror', '-nostdin', '-i', file, '-t', '3', '-f', 'null', '-'],
      { timeout: 30000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error) {
          const code = String(error.code || '');
          if (error.killed || error.signal || code === 'ETIMEDOUT' || code === 'ABORT_ERR') {
            return finish(reject, Object.assign(new Error('视频解码校验工具超时或无法运行'), { code: 'LOCAL_MEDIA_TOOL_ERROR', cause: error }));
          }
          if (['ENOENT', 'EACCES', 'EPERM', 'EINVAL'].includes(code)) {
            return finish(reject, Object.assign(new Error('视频解码校验工具不可用，请修复安装后重试'), { code: 'LOCAL_MEDIA_TOOL_ERROR', cause: error }));
          }
          return finish(reject, Object.assign(new Error('视频解码校验失败，文件可能损坏，请重新下载'), { code: 'MEDIA_DECODE_ERROR', cause: error }));
        }
        if (String(stderr || '').trim()) {
          return finish(reject, Object.assign(new Error('视频解码校验失败，文件可能损坏，请重新下载'), { code: 'MEDIA_DECODE_ERROR' }));
        }
        finish(resolve);
      });
  });
}

async function verifyDownloadQuality(file, quality, existing = false, verifyDecode = false, cancelToken = null) {
  quality = normalizeDownloadQuality(quality);
  const ffprobe = resolveFfmpeg('ffprobe');
  if (!ffprobe) throw Object.assign(new Error('视频检查工具不可用，请修复安装后重试'), { code: 'LOCAL_MEDIA_TOOL_ERROR' });
  const info = await probeVideoInfo(ffprobe, file, undefined, true);
  const prefix = existing ? '已有本地文件' : '片源文件';
  if (!info || ![info.w, info.h, info.duration].every(value => Number.isFinite(value) && value > 0)) {
    throw new Error(`${prefix}缺少有效视频轨、分辨率或时长，未完成下载${existing ? '；文件已保留，请先自行检查或移除' : ''}`);
  }
  if (!meetsDownloadQuality({ width: info.w, height: info.h }, quality)) {
    throw new Error(`${prefix}实际为 ${Math.min(info.w, info.h)}P（${info.w}×${info.h}），不满足 ${quality.toUpperCase()}${existing ? '；文件已保留，如需重新下载请先自行移除本地文件' : '，未自动降级'}`);
  }
  if (verifyDecode) await verifyDownloadDecode(file, cancelToken);
  return `${Math.min(info.w, info.h)}p`;
}

function publishDownloadFile(temporary, destination) {
  // Reuse merge publication: hard-link when supported, exclusive copy on FAT/exFAT.
  require('./src/native/merge-runner').publishMergedOutput(temporary, destination);
  // 发布成功后删除临时名失败（杀软/索引器占用）不应把已完成的下载判为失败。
  try { fs.unlinkSync(temporary); } catch (error) { console.warn('[Download] 临时文件未删除:', temporary, error.code); }
}

// 网络盘挂起（SMB 无响应）没有内核级超时；不设上限会让任务永久停在 downloading 并占满并发槽。
const NAS_EXPORT_TIMEOUT_MS = 10 * 60 * 1000;

async function completeNasExports(task) {
  if (!task.nasDestination && !task.nasTargets?.length) return [];
  const warnings = [];
  for (const destination of task.nasDestination ? [task.nasDestination] : task.nasTargets || []) {
    const controller = new AbortController();
    task.nasAbort = controller;
    const timer = setTimeout(() => controller.abort(), NAS_EXPORT_TIMEOUT_MS);
    timer.unref?.();
    try {
      await copyNasEpisode(task, destination, { signal: controller.signal });
      sendToRenderer('nas-export-done', { seriesId: task.hongguoInfo.series_id, vidIndex: task.hongguoInfo.vid_index, success: true });
    } catch (cause) {
      const cancelled = controller.signal.aborted || task.cancelled;
      const error = cancelled
        ? 'NAS 整理已取消（超时或任务已停止），本地视频已保留；确认共享目录在线后可重新点击「下载到 NAS」'
        : 'NAS 整理失败，请确认共享目录在线后再次点击「下载到 NAS」重试；本地视频已保留';
      if (cancelled) console.warn('[NAS] 整理已取消:', cause?.message || '');
      warnings.push(error);
      sendToRenderer('nas-export-done', { seriesId: task.hongguoInfo.series_id, vidIndex: task.hongguoInfo.vid_index, success: false, error });
    } finally {
      clearTimeout(timer);
      if (task.nasAbort === controller) delete task.nasAbort;
    }
  }
  task.nasWarning = warnings.join('；');
  return warnings;
}

async function executeHongguoDownload(task) {
  const { id, hongguoInfo, filename } = task;
  const { vid, series_title } = hongguoInfo || {};
  const source = axios.CancelToken.source();
  task.cancelSource = source;
  let tmpPath, writer, stopMediaIdle = null, response = null;
  try {
    task.status = 'downloading'; task.cancelled = false; task.progress = 0; delete task.retryAt;
    delete task.qualityNotice; delete task.actualQuality;
    sendToRenderer('download-progress', { id, progress: 0, receivedBytes: 0, totalBytes: 0, qualityNotice: '', actualQuality: null });
    const settings = getCurrentSettings();
    // Old and retried tasks retain their original policy, independent of new defaults.
    const quality = normalizeDownloadQuality(task.downloadQuality);
    const allowLowerQuality = quality !== 'auto' && /^\d{1,30}$/.test(String(vid));
    const notifyQuality = pixels => {
      const lower = allowLowerQuality && pixels > 0 && pixels < Number.parseInt(quality, 10);
      const notice = lower ? `正在下载更低质量片源：${pixels}P（原选 ${quality.toUpperCase()}）` : '';
      if (task.qualityNotice === notice) return;
      task.qualityNotice = notice;
      sendToRenderer('download-progress', { id, qualityNotice: notice });
    };
    const verifyReceived = async file => {
      const actual = await verifyDownloadQuality(file, allowLowerQuality ? 'auto' : quality, false, true, source.token);
      notifyQuality(Number.parseInt(actual, 10));
      return actual;
    };
    // Temporary names are routinely held by antivirus/indexers; failing to delete
    // one after publication must never turn a finished download into a failure.
    const discardTemporary = file => { try { fs.unlinkSync(file); } catch (error) { console.warn('[Download] 临时文件未删除:', file, error.code); } };
    const root = String(settings.root || '').trim() || app.getPath('downloads');
    const downloadDir = task.customDir || seriesDownloadDir(root, hongguoInfo?.series_id, series_title);
    const finalPath = task.savePath || path.join(downloadDir, filename);
    task.savePath = finalPath;
    task.customDir ||= downloadDir;
    if (task.nasDestination) {
      if (task.pathConflict) throw new Error('NAS 文件路径与其他分集冲突，请检查所选文件夹后重试');
      await checkNasDirectory(task.nasDestination);
    }
    else {
      if (task.directoryIdentity) validateDirectoryIdentity(task.directoryIdentity, task.savePath || path.join(downloadDir, filename));
      fs.mkdirSync(downloadDir, { recursive: true });
      if (!task.directoryIdentity) {
        task.directoryIdentity = readDirectoryIdentity(downloadDir);
        if (downloadTasks.includes(task)) persistDownloadTasksQuietly('目录标识');
      }
    }
    // Recheck source access before reusing an existing third-party file or URL.
    if (String(vid).startsWith('hema:')) throw new Error('河马来源已移除，旧任务保留但无法继续下载');
    const checkedPlayInfo = /^(xifan|custom):/.test(String(vid))
      ? await hongguo.fetchPlayUrlSingle(vid, hongguoInfo?.series_id, { quality }) : null;
    if (checkedPlayInfo && !checkedPlayInfo.url) throw new Error(checkedPlayInfo.error || '来源未开放该集');
    // Existing complete files need no additional media transfer.
    source.token.throwIfRequested();
    if (fs.existsSync(finalPath)) {
      if (!hasCompleteTaskFile(task)) throw new Error('已有本地文件不完整或路径冲突，文件已保留，请先自行检查或移除');
      task.actualQuality = await verifyDownloadQuality(finalPath, quality, true);
      source.token.throwIfRequested();
      await completeNasExports(task);
      source.token.throwIfRequested();
      task.status = 'completed'; task.progress = 100; task.endTime = Date.now(); delete task.sourceRetries;
      persistDownloadTasksQuietly('完成');
      sendToRenderer('download-completed', { id, path: finalPath, actualQuality: task.actualQuality, qualityNotice: task.qualityNotice || '' });
      return;
    }
    tmpPath = finalPath + '.enc.tmp';
    const cached = onlineCache.get(onlineCacheKey(vid, quality)) || onlineCache.get(String(vid));
    const sourceId = /^custom:[^:]+/.exec(String(vid))?.[0] || /^(xifan):/.exec(String(vid))?.[1] || 'hongguo';
    let reusedCache = false;
    if (cached?.complete && cached.vid === String(vid) && cached.source === sourceId
      && cached.seriesId === String(hongguoInfo?.series_id || '') && cached.size > 0
      && (cached.filePath || Buffer.isBuffer(cached.buffer) && cached.buffer.length === cached.size)) {
      if (cached.filePath) {
        cached.disk.readers = (cached.disk.readers || 0) + 1;
        try { await fsp.copyFile(cached.filePath, tmpPath); }
        finally { cached.disk.readers--; disposeOnlineDisk(cached); }
      } else await fsp.writeFile(tmpPath, cached.buffer, { mode: 0o600 });
      source.token.throwIfRequested();
      try { task.actualQuality = await verifyDownloadQuality(tmpPath, quality, false, true, source.token); reusedCache = true; }
      catch (_) { discardTemporary(tmpPath); }
      source.token.throwIfRequested();
      checkCustomAccess(vid);
      if (reusedCache) {
        publishDownloadFile(tmpPath, finalPath);
        task.receivedBytes = task.totalBytes = cached.size;
        cached.lastUsed = Date.now();
      }
    }
    if (!reusedCache) await withMediaRecovery(vid, hongguoInfo?.series_id, { playInfo: checkedPlayInfo, quality, allowLowerQuality, force: true, cancelToken: source.token, budgetMs: 10 * 60 * 1000 }, async (playInfo, recoverySignal) => {
      source.token.throwIfRequested();
      notifyQuality(Math.min(Number(playInfo.width), Number(playInfo.height)));
      task.progress = 0; task.receivedBytes = 0; task.totalBytes = 0;
      sendToRenderer('download-progress', { id, progress: 0, receivedBytes: 0, totalBytes: 0 });
      const receiveHls = async () => {
        await prepareHlsFile(playInfo,tmpPath,{signal: recoverySignal,cancelToken:source.token,onProgress:received => { task.receivedBytes = received; sendToRenderer('download-progress',{id,progress:0,receivedBytes:received,totalBytes:0}); }});
        task.actualQuality = await verifyReceived(tmpPath);
        source.token.throwIfRequested(); checkCustomAccess(vid);
        publishDownloadFile(tmpPath,finalPath);
      };
      if (playInfo.format === 'hls') return receiveHls();
      response = await requestMedia(playInfo, { cancelToken: source.token, signal: recoverySignal });
      if (playInfo.format === 'hls') { response.data.destroy(); return receiveHls(); }
      stopMediaIdle = guardMediaIdle(response.data);
      source.token.throwIfRequested();
      const totalLength = Number(response.headers['content-length']) || 0;
      task.totalBytes = totalLength;
      writer = fs.createWriteStream(tmpPath); task.writer = writer;
      let received = 0, lastProgress = 0;
      response.data.on('data', chunk => {
        received += chunk.length; task.receivedBytes = received;
        task.progress = totalLength ? Math.min(99, Math.floor(received / totalLength * 100)) : 0;
        if (Date.now() - lastProgress >= 150 || received === totalLength) {
          sendToRenderer('download-progress', { id, progress: task.progress, receivedBytes: received, totalBytes: totalLength });
          lastProgress = Date.now();
        }
      });
      // pipeline rejects on either side and destroys both streams (including abrupt CDN close).
      await pipeline(response.data, writer, { signal: recoverySignal });
      source.token.throwIfRequested();
      if (!received || (totalLength && received !== totalLength)) throw mediaTransferError('视频下载不完整，请重试');
      if (playInfo.contentKey) {
        const decodedPath = tmpPath + '.decoded';
        try {
          await decryptContentKeyWithFallback(tmpPath, decodedPath, playInfo.contentKey, { cancelToken: source.token, signal: recoverySignal });
          task.actualQuality = await verifyReceived(decodedPath);
          source.token.throwIfRequested();
          publishDownloadFile(decodedPath, finalPath);
        } finally { try { fs.unlinkSync(decodedPath); } catch (_) {} }
        discardTemporary(tmpPath);
      } else if (playInfo.spadeA) {
        const key = hongguo.deriveKey(playInfo.spadeA);
        if (!key) throw new Error('Key 派生失败');
        // Decrypt to another temporary file; never expose partial data as a completed MP4.
        const decodedPath = tmpPath + '.decoded';
        try {
          await decryptInWorker({ srcPath: tmpPath, dstPath: decodedPath, key }, { cancelToken: source.token, signal: recoverySignal });
          task.actualQuality = await verifyReceived(decodedPath);
          source.token.throwIfRequested();
          publishDownloadFile(decodedPath, finalPath);
        }
        finally { try { fs.unlinkSync(decodedPath); } catch (_) {} }
        discardTemporary(tmpPath);
      } else {
        task.actualQuality = await verifyReceived(tmpPath);
        source.token.throwIfRequested();
        publishDownloadFile(tmpPath, finalPath);
      }
    });
    await completeNasExports(task);
    source.token.throwIfRequested();
    task.status = 'completed'; task.progress = 100; task.endTime = Date.now(); delete task.sourceRetries;
    if (task.qualityNotice) task.qualityNotice = task.qualityNotice.replace('正在下载', '已下载');
    persistDownloadTasksQuietly('完成');
    sendToRenderer('download-completed', { id, path: finalPath, actualQuality: task.actualQuality, qualityNotice: task.qualityNotice || '' });
  } catch (error) {
    if (writer && !writer.destroyed) writer.destroy();
    // 取消可能发生在「拿到响应头」与「开始消费 body」之间：不销毁响应流会把 socket 留在连接池里。
    try { response?.data?.destroy?.(); } catch (_) {}
    if (tmpPath) { try { fs.unlinkSync(tmpPath); } catch (_) {} }
    task.qualityNotice = '';
    // A retry may already be queued; the cancelled old run must not overwrite it.
    if (source.token.reason || axios.isCancel(error) || task.cancelled) {
      if (task.status !== 'pending') {
        task.status = 'stopped'; task.error = ''; task.endTime = Date.now();
        sendToRenderer('download-stopped', { id, qualityNotice: '' });
      }
    } else {
      const retries = task.sourceRetries || 0;
      const failure = downloadErrorDetails(error);
      task.status = 'failed'; task.error = failure.message; task.endTime = Date.now();
      if (retries < SOURCE_RETRY_DELAYS.length && isDeferrableSourceError(task, error)) {
        const delays = error.code === 'SOURCE_UNAVAILABLE' || [404, 410].includes(error.mediaStatus)
          ? SOURCE_RETRY_DELAYS : TRANSFER_RETRY_DELAYS;
        const delay = delays[retries];
        task.sourceRetries = retries + 1; task.retryAt = Date.now() + delay;
        const wait = delays === SOURCE_RETRY_DELAYS ? `${delay / 60000} 分钟` : `${delay / 1000} 秒`;
        task.error = `${failure.message} 将在 ${wait}后自动重试（${retries + 1}/${SOURCE_RETRY_DELAYS.length}）。`;
        armSourceRetry(task);
      }
      sendToRenderer('download-failed', { id, error: task.error, retryAt: task.retryAt || null, sourceRetries: task.sourceRetries || 0, qualityNotice: '' });
    }
    persistDownloadTasksQuietly('状态');
  } finally {
    try { stopMediaIdle?.(); } catch (_) {}
    if (task.cancelSource === source) delete task.cancelSource;
    if (task.writer === writer) delete task.writer;
  }
}

// 向渲染进程发送事件
function sendToRenderer(channel, payload) {
  if (mainWindow && mainWindow.webContents && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

// ===== IPC：红果解析与批量下载 =====
ipcMain.handle('hongguo-resolve', async (event, input) => {
  try {
    const seriesId = await hongguo.resolveSeriesId(input);
    const data = await hongguo.fetchEpisodeList(seriesId);
    upsertSeriesRegistry(data);
    return { success: true, data };
  } catch (error) {
    console.error('[Hongguo] 解析失败:', error.message);
    return { success: false, error: error.message };
  }
});

// ===== 搜索：内嵌浏览器嗅探 hongguoduanju.com =====
const SEARCH_SITE = 'https://hongguoduanju.com';
const SEARCH_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const SEARCH_TIMEOUT_MS = 15000;

function sourcePageUrl(value) {
  const url = new URL(value);
  if (url.origin !== SEARCH_SITE || url.username || url.password) throw new Error('仅允许打开红果来源页面');
  return url.href;
}

let searchWindow = null;
let sniffWindow = null;
let searchWindowReady = null;

function getSearchWindow(background = false) {
  const current = background ? sniffWindow : searchWindow;
  if (current && !current.isDestroyed()) return current;
  const win = new BrowserWindow({
    width: 1100,
    height: 820,
    show: false,
    title: '搜索 - 红果短剧',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  // 站内跳转保持在同一个窗口内，避免弹出新窗口
  win.webContents.setWindowOpenHandler(({ url }) => {
    try { win.loadURL(sourcePageUrl(url)).catch(() => {}); } catch (_) {}
    return { action: 'deny' };
  });
  for (const name of ['will-navigate', 'will-redirect']) {
    win.webContents.on(name, (event, url) => {
      try { sourcePageUrl(url); } catch (_) { event.preventDefault(); }
    });
  }
  win.on('closed', () => {
    if (searchWindow === win) searchWindow = null;
    if (sniffWindow === win) sniffWindow = null;
  });
  if (background) sniffWindow = win;
  else searchWindow = win;
  return win;
}

/**
 * 通用卡片提取脚本（分类页 / 搜索页共用）。
 * 只依赖链接里的 series_id（不依赖 hash 类名），剧名优先取 img[alt]，
 * 这样站点改版时更不容易失效。
 */
const SNIFFER_JS = `(() => {
  const out = [];
  const seen = new Set();
  const links = Array.from(document.querySelectorAll('a')).filter((a) =>
    /series_id=\\d{6,}/.test(a.getAttribute('href') || '')
  );
  for (const a of links) {
    const m = (a.getAttribute('href') || '').match(/series_id=(\\d{6,})/);
    if (!m) continue;
    const sid = m[1];
    if (seen.has(sid)) continue;
    seen.add(sid);

    const img = a.querySelector('img');
    let title = (img && img.getAttribute('alt')) || '';
    if (!title) {
      const t = a.querySelector('[class*="title"]');
      title = (t ? t.textContent : a.textContent || '').trim();
    }

    // 封面：优先 picture>source[srcset]（分类页用 picture），兜底 img[src]
    let cover = '';
    const pic = a.querySelector('picture');
    if (pic) {
      const src = pic.querySelector('source[srcset]');
      if (src) cover = (src.getAttribute('srcset') || '').split(' ')[0];
    }
    if (!cover && img) cover = img.getAttribute('src') || img.getAttribute('data-src') || '';

    // 总集数：「全86集」
    let episode_count = 0;
    const epEl = a.querySelector('[class*="episode"]');
    if (epEl) {
      const em = (epEl.textContent || '').match(/(\\d+)\\s*集/);
      if (em) episode_count = parseInt(em[1], 10);
    }

    // 标签
    const tags = Array.from(a.querySelectorAll('[class*="tag-text"]'))
      .map((e) => (e.textContent || '').trim())
      .filter(Boolean)
      .slice(0, 4);

    out.push({
      series_id: sid,
      series_title: title.trim(),
      cover: cover,
      episode_count: episode_count,
      tags: tags,
    });
  }
  return JSON.stringify(out);
})()`;

/**
 * 分类页附加信息：分页元数据 + 可用的题材筛选项。
 * 题材从页面里的 /category/<cat>/<genre> 链接提取，避免硬编码。
 */
const BROWSE_META_JS = `(() => {
  const out = { page: 1, totalPages: 0, total: 0, genres: [] };

  // 1) 优先读页面内嵌的分页数据
  try {
    const html = document.documentElement.innerHTML;
    const m = html.match(/"pagination":\\s*\\{[^}]*"total":(\\d+)[^}]*"pageNum":(\\d+)[^}]*"pageSize":(\\d+)[^}]*"totalPages":(\\d+)/);
    if (m) {
      out.total = parseInt(m[1], 10);
      out.page = parseInt(m[2], 10);
      out.totalPages = parseInt(m[4], 10);
    }
  } catch (e) {}

  // 2) 兜底：从分页链接推算总页数
  if (!out.totalPages) {
    let maxPage = 0;
    document.querySelectorAll('a[href*="page="]').forEach((a) => {
      const m = (a.getAttribute('href') || '').match(/[?&]page=(\\d+)/);
      if (m) maxPage = Math.max(maxPage, parseInt(m[1], 10));
    });
    out.totalPages = maxPage;
  }

  // 3) 题材筛选项：/category/<cat>/<genre>
  const seen = new Set();
  document.querySelectorAll('a[href*="/category/"]').forEach((a) => {
    const href = a.getAttribute('href') || '';
    const m = href.match(/\\/category\\/[a-z0-9\\-]+\\/([a-z0-9\\-]+)/);
    if (!m) return;
    const slug = m[1];
    const label = (a.textContent || '').trim();
    if (!label || label.length > 8 || seen.has(slug)) return;
    seen.add(slug);
    out.genres.push({ slug: slug, label: label });
  });

  return JSON.stringify(out);
})()`;

/** 隐藏搜索窗口串行嗅探；整个任务（含加载和读取）共用超时。 */
async function runSniffOnUrl(url, label, { deadline = 0 } = {}) {
  // 同一窗口串行执行，避免并发导航互相打断
  const task = async () => {
    const budget = deadline > 0 ? Math.min(SEARCH_TIMEOUT_MS, deadline - Date.now()) : SEARCH_TIMEOUT_MS;
    if (budget <= 0) throw new Error('搜索超时，请稍后重试');
    const win = getSearchWindow(true);
    // Reserve the last part of the deadline for empty-page details.
    const pollDeadline = Date.now() + budget * 0.9;
    let expired = false;
    const timeoutError = new Error('搜索超时，请稍后重试');
    const assertActive = () => {
      if (expired) throw timeoutError;
      if (win.isDestroyed()) throw new Error('搜索窗口已关闭，请重试');
    };
    const evaluate = async script => {
      assertActive();
      const value = await win.webContents.executeJavaScript(script, true);
      assertActive();
      return value;
    };
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        if (!win.isDestroyed()) win.destroy();
        reject(timeoutError);
      }, budget);
    });
    const sniff = async () => {
      console.log(`[${label}] 打开:`, url);
      try {
        await win.loadURL(url, { userAgent: SEARCH_UA });
      } catch (e) {
        // loadURL 在页面内有重定向/中断时也可能 reject，这里继续尝试读取 DOM
        console.warn(`[${label}] loadURL 返回异常（继续尝试读取）:`, e.message);
      }
      assertActive();

      let last = [];
      const startedAt = Date.now();
      let reloaded = false;
      while (true) {
        assertActive();
        try {
          const raw = await evaluate(SNIFFER_JS);
          last = JSON.parse(raw || '[]');
        } catch (e) {
          assertActive();
          last = [];
        }
        const now = Date.now();
        if (last.length > 0 || now >= pollDeadline) break;
        // 站点偶发返回“加载失败，请刷新页面重试”；自动刷新一次比空等超时更有用。
        if (!reloaded && now - startedAt >= 4000) {
          let failed = false;
          try {
            failed = (await evaluate(`/加载失败|请刷新页面重试/.test(document.body.innerText || '')`)) === true;
          } catch (_) { failed = false; }
          if (failed) {
            reloaded = true;
            console.log(`[${label}] 页面加载失败，自动刷新一次`);
            try { await win.loadURL(url, { userAgent: SEARCH_UA }); } catch (_) { /* 继续尝试读取 */ }
            assertActive();
            continue;
          }
        }
        await new Promise((r) => setTimeout(r, 400));
      }

      let meta = { page: 1, totalPages: 0, total: 0, genres: [] };
      try {
        meta = JSON.parse((await evaluate(BROWSE_META_JS)) || '{}');
      } catch (_) {}
      assertActive();

      if (!last.length) {
        let pageTitle = '';
        try { pageTitle = await evaluate('document.title'); } catch (_) {}
        assertActive();
        let pageFailed = false;
        try {
          pageFailed = (await evaluate('(() => /加载失败|请刷新页面重试/.test(document.body ? document.body.innerText : ""))()')) === true;
        } catch (_) { pageFailed = false; }
        assertActive();
        // 页面明确报错时不能当成“确实没有结果”，否则搜索失败会被说成没找到。
        if (pageFailed) return { success: false, results: [], pageTitle, meta, error: '红果搜索页面加载失败，请稍后重试' };
        return { success: true, results: [], pageTitle, meta };
      }

      const results = last
        .filter((r) => r.series_id && r.series_title)
        .map((r) => ({
          ...r,
          url: `${SEARCH_SITE}/detail?series_id=${r.series_id}`,
        }));

      console.log(`[${label}] 命中 ${results.length} 部`);
      return { success: true, results, meta };
    };
    try { return await Promise.race([sniff(), timeout]); }
    finally { clearTimeout(timer); }
  };

  // 串行化；deadline 同时覆盖排队时间，避免排队后又拿到完整的 15 秒。
  const prev = searchWindowReady || Promise.resolve();
  const queued = prev.then(task, task);
  searchWindowReady = queued.catch(() => {});
  if (!deadline) return queued;
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    queued.catch(() => {});
    throw new Error('搜索超时，请稍后重试');
  }
  let guardTimer;
  const guard = new Promise((_, reject) => {
    guardTimer = setTimeout(() => reject(new Error('搜索超时，请稍后重试')), remaining);
  });
  try { return await Promise.race([queued, guard]); }
  finally { clearTimeout(guardTimer); }
}

async function runSearchSniff(keyword, options = {}) {
  return runSniffOnUrl(`${SEARCH_SITE}/search/${encodeURIComponent(keyword)}`, 'Search', { deadline: options.deadline || 0 });
}

// ===== 浏览：分类页（含题材筛选与分页）=====
const BROWSE_CATEGORIES = [
  { slug: 'real-drama', label: '真人剧' },
  { slug: 'comic-drama', label: '漫剧' },
  { slug: 'ai-drama', label: 'AI剧' },
  { slug: 'comic', label: '漫画' },
  { slug: 'hot-drama', label: '综合热播榜', group: 'rank' },
  { slug: 'hot-real-drama', label: '真人热播榜', group: 'rank' },
  { slug: 'hot-comic-drama', label: '漫剧热播榜', group: 'rank' },
  { slug: 'hot-ai-drama', label: 'AI 热播榜', group: 'rank' },
];

ipcMain.handle('browse-categories', async () => BROWSE_CATEGORIES);

async function invalidateCustomSource(id) {
  require('./src/native/custom-source').cancelRequests(id);
  const prefix = `custom:${id}:`;
  for (const [streamId, session] of [...onlineSessions]) if (session.vid.startsWith(prefix)) releaseOnlineSession(streamId);
  for (const [key, job] of [...onlinePreparing]) if (key.startsWith(prefix)) { job.controller.abort(); onlinePreparing.delete(key); }
  for (const key of [...onlineCache.keys()]) if (key.startsWith(prefix)) deleteOnlineCacheEntry(key);
  for (const job of compatPreparing.values()) if (job.sourceVid.startsWith(prefix)) cancelCompatJob(job);
  await Promise.all(downloadTasks.filter(task => String(task.hongguoInfo?.vid).startsWith(prefix) && isTaskInFlight(task)).map(task => stopTaskAndWait(task).catch(() => {})));
  try { saveDownloadTasks(); } catch (_) { /* storage-error already reports task persistence independently. */ }
}
ipcMain.handle('get-custom-sources', async () => ({success:true,sources:getCurrentSettings().custom_sources || []}));
ipcMain.handle('get-media-sources', async () => ({ success: true, sources: require('./src/native/media-sources').getMediaSources(getCurrentSettings()) }));
ipcMain.handle('set-builtin-source-enabled', async (_event, id, enabled) => {
  try {
    store.saveSettings(require('./src/native/media-sources').setBuiltinSourceEnabled(getCurrentSettings(), id, enabled));
    for (const win of new Set([mainWindow, ...BrowserWindow.getAllWindows()])) {
      if (win?.webContents && !win.webContents.isDestroyed()) win.webContents.send('media-sources-changed');
    }
    return { success: true };
  } catch (error) { return { success: false, error: error.message }; }
});
ipcMain.handle('save-custom-source', async (_event,draft) => {
  try {
    const source = require('./src/native/custom-source').validateSource(draft);
    const settings = getCurrentSettings(), sources = settings.custom_sources || [];
    if (source.id && !sources.some(item => item.id === source.id)) throw new Error('播放源不存在');
    source.id ||= randomUUID();
    const next = sources.some(item => item.id === source.id) ? sources.map(item => item.id === source.id ? source : item) : [...sources,source];
    store.saveSettings({...settings,custom_sources:next});
    await invalidateCustomSource(source.id);
    return {success:true,source};
  } catch (error) { return {success:false,error:error.message}; }
});
ipcMain.handle('delete-custom-source', async (_event,id) => {
  try {
    const settings = getCurrentSettings();
    if (!(settings.custom_sources || []).some(source => source.id === id)) throw new Error('播放源不存在');
    store.saveSettings({...settings,custom_sources:settings.custom_sources.filter(source => source.id !== id)});
    await invalidateCustomSource(id); return {success:true};
  } catch (error) { return {success:false,error:error.message}; }
});
ipcMain.handle('test-custom-source', async (_event,draft) => {
  try { return await require('./src/native/custom-source').testCustomSource(draft); }
  catch (error) { return {success:false,error:error.message}; }
});


ipcMain.handle('browse-list', async (_event, options) => {
  if (options?.source === 'xifan' && getCurrentSettings().builtin_sources?.xifan === false) return { success: false, results: [], error: '此来源已关闭，可在设置中重新开启' };
  if (proxyStartupFallback) return { success: false, error: '网络代理配置无效，请先在设置中修复或明确关闭代理。' };
  if ((!options?.source || options.source === 'hongguo') && options?.catalogChannel != null
    && !['app', 'web'].includes(options.catalogChannel)) return { success: false, error: '不支持的红果目录线路' };
  const sourceId = String(options?.source || '');
  if (sourceId === 'hema' || sourceId.startsWith('hema:')) return { success: false, error: '河马来源已移除' };
  const moduleName = sourceId.startsWith('custom:') ? './src/native/custom-source'
    : sourceId === 'xifan' ? './src/native/xifan'
      : options?.catalogChannel === 'web' ? './src/native/catalog' : './src/native/hongguo-app-catalog';
  const catalogOptions = moduleName === './src/native/catalog'
    ? { ...options, allowTrustedDns: resolveProxyConfig(getCurrentSettings()).mode === 'direct' } : options;
  return require(moduleName).browseList(catalogOptions, (authInfo, callback) => {
    if (matchesProxyAuth(authInfo)) callback(activeProxyAuth.username, activeProxyAuth.password);
    else callback();
  });
});

const normalizeSearchTitle = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

/** 标点/空格导致原名搜不到时，给出最多两个去标点或取首段的补搜词。 */
function relaxedHongguoQueries(keyword) {
  const text = String(keyword || '').normalize('NFKC').trim();
  const stripped = text.replace(/[\s\p{P}\p{S}]+/gu, '');
  const candidates = [];
  if (stripped && stripped !== text) candidates.push(stripped);
  const firstClause = text.split(/[\s\p{P}\p{S}]+/u).map(part => part.trim()).find(part => part.length >= 2);
  if (firstClause && firstClause !== text && !candidates.includes(firstClause)) candidates.push(firstClause);
  return candidates.slice(0, 2);
}

let appSearchCooldownUntil = 0;
const APP_SEARCH_COOLDOWN_MS = 2 * 60 * 1000;
let newReleaseCooldownUntil = 0;
const NEW_RELEASE_COOLDOWN_MS = 30 * 1000;
let proxyStartupFallback = false;

/**
 * 官网搜索没有标题匹配时，用 App「近 7 天上新」列表补搜。
 * 只用于第一页，且失败不影响官网结果；成功结果带 new_release 标记。
 */
async function searchNewReleasesForSearch(keyword, options = {}) {
  const { deadline } = options || {};
  // 单字/纯标点搜索无法在上新列表里做有效标题匹配，也不值得为它多打两次 App 接口。
  const normalized = String(keyword || '').normalize('NFKC').replace(/[\s\p{P}\p{S}]+/gu, '');
  if (normalized.length < 2) return { results: [], checked: false, error: '' };
  if (Date.now() < newReleaseCooldownUntil) {
    return { results: [], partial: false, checked: false, error: 'App 上新补搜暂时不可用，请稍后重试' };
  }
  const budget = Number(deadline) || 0;
  if (!budget || budget - Date.now() < 900) return { results: [], checked: false, error: '' };
  try {
    const module = require('./src/native/hongguo-app-new');
    const detailed = await module.searchNewReleasesDetailed(keyword, {
      deadline: Math.min(budget, Date.now() + 8000),
    });
    if (detailed?.partial && !detailed?.results?.length) newReleaseCooldownUntil = Date.now() + NEW_RELEASE_COOLDOWN_MS;
    else newReleaseCooldownUntil = 0;
    return {
      results: Array.isArray(detailed?.results) ? detailed.results : [],
      partial: detailed?.partial === true,
      checked: true,
      error: detailed?.partial ? 'App 上新目录只读取到部分分类' : '',
    };
  } catch (error) {
    newReleaseCooldownUntil = Date.now() + NEW_RELEASE_COOLDOWN_MS;
    console.warn('[Search] App 上新补搜失败:', error?.message || error);
    return { results: [], checked: true, error: error?.message || 'App 上新补搜失败' };
  }
}

function mergeNewReleases(results, extras) {
  const map = new Map((results || []).map(item => [String(item.series_id), item]));
  for (const extra of extras) {
    if (!extra?.series_id) continue;
    const id = String(extra.series_id);
    const existing = map.get(id);
    if (existing) {
      map.set(id, { ...extra, ...existing, new_release: true,
        ...(extra.released_today ? { released_today: true } : {}) });
    } else {
      map.set(id, extra);
    }
  }
  return [...map.values()];
}

async function searchAtSource(keyword, options = {}) {
  const page = options.page === undefined ? 1 : options.page;
  if (!Number.isSafeInteger(page) || page < 1 || page > 50) throw new Error('搜索页码必须是 1 至 50 的整数');
  const source = options.source || 'hongguo';
  if (source === 'hema' || source.startsWith('hema:')) throw new Error('河马来源已移除');
  if (source === 'xifan' && getCurrentSettings().builtin_sources?.xifan === false) throw new Error('此来源已关闭，可在设置中重新开启');
  if (page > 1 && source !== 'hongguo' && options.channel && options.channel !== source) throw new Error('搜索通道已变化，请重新搜索');
  const response = await searchAtSourcePage(keyword, { ...options, page });
  if (!response?.success) return response;
  const hasMore = response.hasMore === true && page < 50;
  return { ...response, channel: response.channel || source, page, hasMore,
    nextPage: hasMore ? page + 1 : null, cursor: response.cursor || null,
    meta: { ...(response.meta || {}), page, hasMore } };
}

async function searchAtSourcePage(keyword, options = {}) {
  const deadline = Number(options?.deadline) || 0;
  if (String(options?.source).startsWith('custom:')) return require('./src/native/custom-source').searchSeries(keyword, options);
  if (options?.source === 'hema') throw new Error('河马来源已移除');
  if (options?.source === 'xifan') return require('./src/native/xifan').search(keyword, options.page, { deadline });
  if (options?.source && options.source !== 'hongguo') throw new Error('不支持的搜索来源');
  const page = options.page;
  const searchQuery = normalizeSearchTitle(keyword);
  const reserveNewRelease = page === 1 && options?.fuzzy !== false && searchQuery.length >= 2;
  const officialDeadline = reserveNewRelease && deadline
    ? Math.min(deadline, Date.now() + 12000)
    : deadline;
  const requestOptions = deadline ? { deadline } : undefined;
  const officialRequestOptions = officialDeadline ? { deadline: officialDeadline } : undefined;
  const hasTitleMatch = items => !!searchQuery && items.some(item => normalizeSearchTitle(item.series_title).includes(searchQuery));
  const hasExactTitleMatch = items => !!searchQuery && items.some(item => normalizeSearchTitle(item.series_title) === searchQuery);
  // 第 2 页起必须固定第一页选中的通道，不能中途换源造成重复/漏结果。
  if (page > 1) {
    if (options?.channel === 'app') {
      try {
        const result = await require('./src/native/hongguo-app-search').searchApp(keyword, { page, cursor: options.cursor || null, deadline });
        appSearchCooldownUntil = 0;
        return { ...result, via: 'app', meta: { total: result.results.length, page, hasMore: result.hasMore, relaxed: false } };
      } catch (error) {
        appSearchCooldownUntil = Date.now() + APP_SEARCH_COOLDOWN_MS;
        throw error;
      }
    }
    if (options?.channel === 'web') {
      const response = await searchHongguo(keyword, { ...requestOptions, page });
      return { ...response, success: true, via: 'api', channel: 'web', page, cursor: { page, nextPage: response.nextPage || null }, hasMore: !!response.hasMore, meta: { total: response.total, page, totalPages: response.totalPages, hasMore: !!response.hasMore, relaxed: false } };
    }
    throw new Error('该搜索通道不支持加载更多，请重新搜索');
  }
  const appEnabled = (options?.appSearch === true || (options?.appSearch !== false && getCurrentSettings().search_app_enabled === true))
    && Date.now() >= appSearchCooldownUntil;
  let appFallbackError = '';
  if (appEnabled) {
    try {
      const appDeadline = Math.min(deadline || Date.now() + 8000, Date.now() + 8000);
      const app = await require('./src/native/hongguo-app-search').searchApp(keyword, { page: 1, deadline: appDeadline });
      if (app.results.length && hasTitleMatch(app.results)) {
        appSearchCooldownUntil = 0;
        return { ...app, via: 'app', pageTitle: '', meta: { total: app.results.length, page: 1, hasMore: app.hasMore, relaxed: false } };
      }
      appSearchCooldownUntil = 0;
      appFallbackError = app.results.length ? 'App 搜索没有标题匹配' : 'App 搜索没有返回结果';
    } catch (error) {
      appSearchCooldownUntil = Date.now() + APP_SEARCH_COOLDOWN_MS;
      appFallbackError = error.message || 'App 搜索不可用';
      console.warn('[Search] 红果 App 搜索失败，回退官网:', appFallbackError);
    }
  }
  // 官网搜索页的结果由前端请求 /api/search/result 后渲染；直接调用接口
  // 避免一次页面加载失败就空等到 15 秒。接口结构变化时才退回页面嗅探。
  try {
    const response = await searchHongguo(keyword, officialRequestOptions);
    let results = response.results;
    const attempted = [], fuzzyErrors = [];
    if (options?.fuzzy !== false && !hasTitleMatch(results)) {
      // 标点/空格让来源没搜到原名时，先用去标点全名、再用首段各补搜一次；
      // 命中完整标题或两次都失败就停止，最多两次额外请求。
      for (const relaxed of relaxedHongguoQueries(keyword)) {
        if (deadline && Date.now() >= deadline) { fuzzyErrors.push('搜索时间预算已用完'); break; }
        try {
          const extra = await searchHongguo(relaxed, officialRequestOptions);
          const merged = new Map(results.map(item => [String(item.series_id), item]));
          for (const item of extra.results) {
            const id = String(item.series_id);
            if (!merged.has(id)) merged.set(id, { ...item, fuzzy: true, fuzzy_query: relaxed });
          }
          results = [...merged.values()];
          attempted.push(relaxed);
          if (hasTitleMatch(results)) break;
        } catch (error) {
          if (error?.retryable === false) throw error;
          fuzzyErrors.push(error.message || '补搜失败');
          console.warn('[Search] 红果模糊补搜失败:', error.message);
        }
      }
    }
    // 官网没有标题匹配（常见于当天刚上线、搜索索引未同步），用 App 上新列表补搜。
    // 短剧名还要排除“老剧名包含新剧名”的遮蔽，例如搜「接班」只返回《接班人的考题》。
    // Any non-exact result can be an older title that merely contains the query.
    // For longer titles, a "contains" match previously suppressed the new-release
    // lookup even when the exact new drama existed.
    const needsNewRelease = searchQuery.length >= 2 && !hasExactTitleMatch(results);
    let newRelease = { results: [], checked: false, error: '' };
    if (options?.fuzzy !== false && needsNewRelease) {
      // When the website already has usable results, give the App supplement a
      // short additive budget instead of blocking the whole search for 8 seconds.
      const supplementDeadline = results.length
        ? Math.min(deadline || Date.now() + 2500, Date.now() + 2500)
        : deadline;
      newRelease = await searchNewReleasesForSearch(keyword, { deadline: supplementDeadline });
      if (newRelease.results.length) results = mergeNewReleases(results, newRelease.results);
    }
    const relaxedQuery = attempted.join('、');
    const meta = {
      total: response.total,
      page: response.page,
      totalPages: response.totalPages,
      hasMore: response.hasMore,
      relaxed: attempted.length > 0,
      relaxedQuery,
      newRelease: newRelease.results.length,
      newReleaseChecked: newRelease.checked,
      newReleasePartial: newRelease.partial === true,
      ...(newRelease.error ? { newReleaseError: newRelease.error } : {}),
    };
    const webMeta = { ...meta, channel: 'web', cursor: { page: response.page, nextPage: response.nextPage || null }, hasMore: !!response.hasMore };
    const supplementalErrors = [
      ...fuzzyErrors,
      ...(newRelease.error || (newRelease.checked && newRelease.partial)
        ? [newRelease.error || 'App 上新目录只读取到部分分类'] : []),
    ];
    if (supplementalErrors.length && !results.length) {
      // 原词和补搜都没有结果，不能把服务错误说成“没有找到”。
      return { success: false, results: [], via: 'api', channel: 'web', partial: true,
        error: `搜索未完成：${[...new Set(supplementalErrors)].join('；')}`, meta: webMeta, appError: appFallbackError };
    }
    if (supplementalErrors.length) {
      return { success: true, results, pageTitle: '', via: 'api', channel: 'web', partial: true,
        error: `补充搜索未完成：${[...new Set(supplementalErrors)].join('；')}`, meta: webMeta,
        hasMore: !!response.hasMore, cursor: { page: response.page, nextPage: response.nextPage || null }, appError: appFallbackError };
    }
    return { success: true, results, pageTitle: '', via: 'api', channel: 'web', meta: webMeta, hasMore: !!response.hasMore, cursor: { page: response.page, nextPage: response.nextPage || null }, appError: appFallbackError };
  } catch (error) {
    if (error?.retryable === false) throw error;
    const message = error?.message || String(error || '搜索失败');
    console.warn('[Search] 红果接口失败:', message);
    if (!appEnabled && options?.appSearch !== false && Date.now() >= appSearchCooldownUntil
      && error?.kind !== 'input' && (!deadline || deadline - Date.now() >= 1000)) {
      try {
        const appDeadline = Math.min(deadline || Date.now() + 8000, Date.now() + 8000);
        const app = await require('./src/native/hongguo-app-search').searchApp(keyword, { page: 1, deadline: appDeadline });
        appSearchCooldownUntil = 0;
        if (app.results.length) {
          return { ...app, via: 'app', pageTitle: '', partial: true,
            error: `官网搜索未完成：${message}；已自动切换 App 搜索`, apiError: message,
            meta: { total: app.results.length, page: 1, hasMore: app.hasMore, relaxed: false } };
        }
        appFallbackError = 'App 搜索没有返回结果';
      } catch (appError) {
        appSearchCooldownUntil = Date.now() + APP_SEARCH_COOLDOWN_MS;
        appFallbackError = appError?.message || 'App 搜索不可用';
        console.warn('[Search] 官网失败后的 App 搜索也未完成:', appFallbackError);
      }
    }
    // 接口 5xx/结构变化时 App 上新列表仍可能可用，能补到当天新剧就不必只报错或空等页面嗅探。
    if (page === 1 && options?.fuzzy !== false && searchQuery.length >= 2) {
      const newRelease = await searchNewReleasesForSearch(keyword, { deadline });
      const newReleaseIssue = newRelease.error || (newRelease.partial ? 'App 上新目录只读取到部分分类' : '');
      if (newRelease.results.length) {
        return { success: true, results: newRelease.results, pageTitle: '', via: 'app-new', channel: 'app-new', page: 1,
          total: newRelease.results.length, totalPages: 0, hasMore: false, nextPage: null, cursor: null, partial: true,
          error: `官网搜索未完成：${message}；已显示 App 上新补搜结果${newReleaseIssue ? `；App 上新补搜未完成：${newReleaseIssue}` : ''}`,
          meta: { total: newRelease.results.length, page: 1, totalPages: 0, hasMore: false, relaxed: false,
            newRelease: newRelease.results.length, newReleaseChecked: true, newReleasePartial: newRelease.partial === true,
            ...(newReleaseIssue ? { newReleaseError: newReleaseIssue } : {}) },
          apiError: message, appError: appFallbackError };
      }
      if (newRelease.checked && newReleaseIssue) {
        return { success: false, results: [], via: 'app-new', channel: 'app-new', page: 1, partial: true,
          error: `官网搜索未完成：${message}；App 上新补搜未完成：${newReleaseIssue}`,
          meta: { total: 0, page: 1, totalPages: 0, hasMore: false, relaxed: false,
            newRelease: 0, newReleaseChecked: true, newReleasePartial: newRelease.partial === true,
            newReleaseError: newReleaseIssue },
          apiError: message, appError: appFallbackError };
      }
    }
    if (error.fallback !== true) throw error;
    if (deadline && Date.now() >= deadline) {
      return { success: false, results: [], via: 'dom', partial: true, error: '搜索超时，页面兜底未开始', apiError: error.message };
    }
    try {
      const sniffed = await runSearchSniff(keyword, { deadline });
      return { ...sniffed, via: 'dom', channel: 'dom', hasMore: false, cursor: null, apiError: error.message, appError: appFallbackError };
    } catch (fallbackError) {
      console.warn('[Search] 页面兜底失败:', fallbackError.message);
      return { success: false, results: [], via: 'dom', partial: true, error: `搜索未完成：${fallbackError.message}`, apiError: error.message };
    }
  }
}

ipcMain.handle('search-series', async (event, keyword, options = {}) => {
  try {
    const deadline = Date.now() + 20000;
    return await seriesSearch.searchSeries(keyword, (kw, call) => searchAtSource(kw, { ...options, deadline, ...(call || {}) }), [], { deadline });
  } catch (error) {
    console.error('[Search] 失败:', error.message);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('search-series-more', async (event, keyword, options = {}) => {
  try {
    if (!Number.isSafeInteger(options?.page) || options.page < 2 || options.page > 50) throw new Error('加载更多页码必须是 2 至 50 的整数');
    const deadline = Date.now() + 12000;
    return await searchAtSource(keyword, { ...options, deadline, fuzzy: false });
  } catch (error) {
    return { success: false, results: [], error: error.message, channel: options?.channel || '', cursor: options?.cursor || null };
  }
});

ipcMain.handle('find-series-sequels', async (_event, seriesId, options = {}) => {
  const entry = seriesRegistry.find(item => String(item.series_id) === String(seriesId));
  if (!entry) return { success: false, results: [], error: '未找到该剧档案，请先打开剧集详情。' };
  const deadline = Date.now() + 22000;
  return seriesSearch.findSeriesSequels(entry, seriesRegistry.filter(item => !item.forgotten),
    (kw, call) => searchAtSource(kw, { source: watchHistory.sourceOf(String(entry.series_id)), deadline, ...(call || {}) }),
    { localOnly: options?.localOnly === true, deadline });
});

// 选集页「同系列各季」：同一族（含低季与无季号）全部返回，交由渲染层展示与切换
ipcMain.handle('find-series-seasons', async (_event, seriesId) => {
  const entry = seriesRegistry.find(item => String(item.series_id) === String(seriesId));
  if (!entry) return { success: false, seasons: [], error: '未找到该剧档案，请先打开剧集详情。' };
  const deadline = Date.now() + 15000;
  return seriesSearch.findSeriesSeasons(entry, seriesRegistry.filter(item => !item.forgotten),
    (kw, call) => searchAtSource(kw, { source: seriesSearch.sourceFamilyOf(String(entry.series_id)), deadline, ...(call || {}) }),
    { deadline });
});

// 搜索选中某部剧后，拉取完整分集并登记档案
ipcMain.handle('search-resolve', async (event, seriesId) => {
  try {
    if (!seriesId) return { success: false, error: '缺少 series_id' };
    const data = await hongguo.fetchEpisodeList(String(seriesId));
    upsertSeriesRegistry(data);
    return { success: true, data };
  } catch (error) {
    console.error('[Search] 拉取分集失败:', error.message);
    return { success: false, error: error.message };
  }
});

// 搜索窗口可见性（超时兜底：让用户自己操作）
ipcMain.handle('search-window-show', async (event, visible, sourceUrl) => {
  let target;
  try { if (sourceUrl) target = sourcePageUrl(sourceUrl); }
  catch (error) { return { success: false, error: error.message }; }
  const win = getSearchWindow();
  if (target) {
    try { await win.loadURL(target, { userAgent: SEARCH_UA }); }
    catch (error) { return { success: false, error: error.message }; }
  }
  if (visible) {
    win.show();
    win.focus();
  } else {
    win.hide();
  }
  return { success: true };
});

// 已登记的短剧档案（不含被用户移除的）
ipcMain.handle('get-series-list', async (event, options) => {
  const list = visibleSeries();
  // 合并候选与实际合并共用磁盘检查，不能把在线播放档案当成已下载。
  return options?.downloadedOnly === true
    ? list.filter(series => collectSeriesEpisodeFiles(series.series_id, series.series_title).ordered.length > 0)
    : list;
});

/** 从列表移除一部短剧（只取消登记，不删本地文件） */
ipcMain.handle('remove-series', async (event, seriesId) => {
  const sid = String(seriesId);
  const entry = seriesRegistry.find((s) => String(s.series_id) === sid);
  if (!entry) return { success: false, error: '未找到该剧' };
  entry.dismissed = true;
  saveSeriesRegistry();
  return { success: true };
});

/** 保留播放与文件索引，仅从可恢复的列表中永久移除。 */
ipcMain.handle('forget-series', async (_event, seriesId, options = {}) => {
  try {
    const sid = String(seriesId);
    if (!seriesRegistry.some(entry => String(entry.series_id) === sid)) return { success: false, error: '未找到该剧' };
    if (options.clearCache === true) await clearSeriesPlaybackCache(sid);
    const next = seriesRegistry.map(entry => String(entry.series_id) === sid ? { ...entry, dismissed: true, forgotten: true } : entry);
    store.saveSeries(next);
    seriesRegistry = next;
    return { success: true };
  } catch (error) { return { success: false, error: error.message }; }
});

/** 批量移除没有下载过任何一集的短剧（清理浏览时留下的空档案） */
ipcMain.handle('purge-empty-series', async () => {
  let removed = 0;
  for (const s of seriesRegistry) {
    if (s.dismissed) continue;
    const files = collectSeriesEpisodeFiles(s.series_id, s.series_title);
    const hasDiskFile = [...files.episodePaths, ...files.mergedPaths].some(file => {
      try { return fs.statSync(file).size > 1024 * 100; } catch (_) { return false; }
    });
    if (!hasDiskFile && !files.scanFailed) {
      s.dismissed = true;
      removed++;
    }
  }
  if (removed > 0) saveSeriesRegistry();
  return { success: true, count: removed };
});

/**
 * 从磁盘补回下载任务记录。
 * 用于任务记录丢失/被清空、或早期版本直接下载没登记的情况——
 * 只要磁盘上有文件且剧集档案里有对应集号，就重新登记为「已完成」。
 */
function rescanDownloadsFromDisk() {
  let added = 0;
  for (const s of seriesRegistry) {
    const sid = String(s.series_id);
    let scanned;
    try {
      scanned = collectSeriesEpisodeFiles(sid, s.series_title);
    } catch (_) {
      continue;
    }
    if (!scanned.dir || !scanned.ordered.length) continue;

    const existing = new Set(
      downloadTasks
        .filter((t) => t.hongguoInfo && String(t.hongguoInfo.series_id) === sid)
        .map((t) => Number(t.hongguoInfo.vid_index))
    );

    for (const f of scanned.ordered) {
      if (existing.has(f.vid_index)) continue;
      const ep = (s.episodes || []).find((e) => Number(e.vid_index) === f.vid_index);
      let size = 0;
      try { size = fs.statSync(f.path).size; } catch (_) {}
      downloadTasks.unshift({
        id: 'rescanned_' + randomUUID(),
        batchId: 'rescanned',
        savePath: f.path,
        customDir: scanned.dir,
        directoryIdentity: readDirectoryIdentity(path.dirname(f.path)),
        filename: f.filename,
        title: `《${s.series_title}》第${String(f.vid_index).padStart(3, '0')}集`,
        platform: 'hongguo',
        type: 'hongguo',
        status: 'completed',
        progress: 100,
        receivedBytes: size,
        totalBytes: size,
        startTime: Date.now(),
        videoInfo: {
          author: s.series_title,
          title: `《${s.series_title}》第${String(f.vid_index).padStart(3, '0')}集`,
          cover: s.cover || '',
          aweme_id: ep ? ep.vid : '',
        },
        hongguoInfo: {
          vid: ep ? ep.vid : '',
          series_id: sid,
          series_title: s.series_title,
          vid_index: f.vid_index,
          ep_title: ep ? ep.title : '',
        },
      });
      existing.add(f.vid_index);
      added++;
    }
  }
  if (added > 0) saveDownloadTasks();
  console.log(`[Rescan] 从磁盘补回 ${added} 条下载记录`);
  return { success: true, count: added };
}

ipcMain.handle('rescan-downloads', async () => {
  try {
    return rescanDownloadsFromDisk();
  } catch (error) {
    console.error('[Rescan] 失败:', error.message);
    return { success: false, error: error.message };
  }
});

/** 恢复显示被移除的短剧 */
ipcMain.handle('restore-dismissed-series', async () => {
  let n = 0;
  for (const s of seriesRegistry) {
    if (s.dismissed && !s.forgotten) { s.dismissed = false; n++; }
  }
  if (n > 0) saveSeriesRegistry();
  return { success: true, count: n };
});

ipcMain.handle('dismissed-count', async () => seriesRegistry.filter((s) => s.dismissed && !s.forgotten).length);

// ===== 一键合并（ffmpeg concat 流复制，无损且快）=====
let mergeTasks = []; // { id, seriesId, seriesTitle, status, progress, output, total, done, error }
const mergeRuns = new Map();

function resolveFfmpeg(name) {
  const executable = process.platform === 'win32' ? `${name}.exe` : name;
  // 正式包只用随包二进制。PATH / WinGet 只留给开发运行，避免打包后误用系统上的任意同名程序。
  const devLookup = typeof app !== 'undefined' && app.isPackaged !== true;
  const candidates = [
    // 可执行资源必须位于 asar 外；Finder 启动不依赖终端的 PATH。
    process.resourcesPath ? path.join(process.resourcesPath, 'bin', executable) : null,
    path.join(__dirname, 'build', 'ffmpeg', `${process.platform}-${process.arch}`, executable),
    path.join(__dirname, 'build', 'ffmpeg', executable),
  ];
  if (devLookup) {
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
      const bare = process.platform === 'win32' ? dir.replace(/^"(.*)"$/, '$1') : dir;
      if (bare) candidates.push(path.join(bare, executable));
    }
  }
  for (const c of candidates) {
    if (!c) continue;
    try {
      fs.accessSync(c, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
      if (fs.statSync(c).isFile()) return c;
    } catch (_) {}
  }
  // 兜底：开发时扫 winget 安装目录
  if (!devLookup || process.platform !== 'win32' || !process.env.LOCALAPPDATA) return null;
  try {
    const base = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages');
    if (base && fs.existsSync(base)) {
      for (const d of fs.readdirSync(base)) {
        if (!/ffmpeg/i.test(d)) continue;
        const exe = path.join(base, d);
        const found = findFileRecursive(exe, `${name}.exe`, 6);
        if (found) return found;
      }
    }
  } catch (_) {}
  return null;
}

function findFileRecursive(dir, fileName, depth) {
  if (depth < 0) return null;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return null;
  }
  for (const e of entries) {
    if (e.isFile() && e.name.toLowerCase() === fileName.toLowerCase()) return path.join(dir, e.name);
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const r = findFileRecursive(path.join(dir, e.name), fileName, depth - 1);
    if (r) return r;
  }
  return null;
}

function probeDuration(ffprobePath, file, task) {
  return new Promise((resolve) => {
    const { execFile } = require('child_process');
    const child = execFile(ffprobePath, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file],
      { timeout: 30000 },
      (err, stdout) => {
        if (task?.child === child) delete task.child;
        if (err) return resolve(0);
        const d = parseFloat(String(stdout).trim());
        resolve(Number.isFinite(d) ? d : 0);
      });
    if (task) task.child = child;
  });
}

function probeVideoInfo(ffprobePath, file, task, rejectToolErrors = false) {
  return new Promise((resolve, reject) => {
    const { execFile } = require('child_process');
    const child = execFile(ffprobePath, ['-v', 'error', '-show_data_hash', 'sha256',
      '-show_entries', 'stream=codec_type,codec_name,codec_tag_string,profile,level,width,height,pix_fmt,sample_aspect_ratio,r_frame_rate,time_base,extradata_hash,sample_rate,channels,channel_layout,bit_rate,color_range,color_space,color_transfer,color_primaries,field_order:format=duration,bit_rate,size', '-of', 'json', file],
      { timeout: 30000 }, (err, stdout) => {
        if (task?.child === child) delete task.child;
        if (err) {
          if (rejectToolErrors && (typeof err.code === 'string' || err.killed)) {
            return reject(Object.assign(new Error('视频检查工具无法运行，请检查安装与权限后重试'), { code: 'LOCAL_MEDIA_TOOL_ERROR', cause: err }));
          }
          return resolve(null);
        }
        try { resolve(require('./src/native/merge-plan').readMergeInfo(JSON.parse(stdout))); }
        catch (_) { resolve(null); }
      });
    if (task) task.child = child;
  });
}

ipcMain.handle('get-ffmpeg-status', async () => {
  const ff = resolveFfmpeg('ffmpeg');
  const fp = resolveFfmpeg('ffprobe');
  return { success: true, ffmpeg: ff, ffprobe: fp, available: !!ff && !!fp };
});

function diagnosticsSnapshot() {
  const settings = getCurrentSettings();
  const ffmpeg = resolveFfmpeg('ffmpeg');
  const ffprobe = resolveFfmpeg('ffprobe');
  return buildDiagnostics({
    app: {
      version: APP_VERSION,
      platform: process.platform,
      arch: process.arch,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      preview: IS_PREVIEW,
      configMode: portableConfig.mode,
    },
    processInfo: { uptime: process.uptime(), pid: process.pid },
    settings,
    tasks: store.getTasks(),
    series: store.getSeries(),
    playback: store.getPlayback(),
    mergeTasks: store.getMergeTasks(),
    storageError,
    updaterState: appUpdateState(),
    ffmpeg,
    ffprobe,
    downloadRoot: settings.root || app.getPath('downloads'),
  });
}

ipcMain.handle('get-diagnostics', async () => ({ success: true, report: diagnosticsSnapshot() }));
ipcMain.handle('export-diagnostics', async () => {
  const report = diagnosticsSnapshot();
  const stamp = report.generatedAt.replace(/[:.]/g, '-');
  const result = await dialog.showSaveDialog(mainWindow, {
    title: '导出诊断信息',
    defaultPath: path.join(app.getPath('downloads'), `hongguo-diagnostics-${stamp}.json`),
    filters: [{ name: 'JSON 文件', extensions: ['json'] }],
    properties: ['showOverwriteConfirmation'],
  });
  if (result.canceled || !result.filePath) return { success: false, cancelled: true };
  fs.writeFileSync(result.filePath, `${JSON.stringify(report, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  return { success: true, fileName: path.basename(result.filePath) };
});

function pathInside(root, target) {
  if (!root || !target) return false;
  let base = path.resolve(String(root));
  let file = path.resolve(String(target));
  try { if (fs.existsSync(base)) base = fs.realpathSync(base); } catch (_) {}
  try { if (fs.existsSync(file)) file = fs.realpathSync(file); } catch (_) {}
  if (process.platform === 'win32') {
    base = base.toLowerCase();
    file = file.toLowerCase();
  }
  const rel = path.relative(base, file);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function readDirectoryIdentity(directory) {
  directory = fs.realpathSync(directory);
  const stat = fs.lstatSync(directory, { bigint: true });
  if (!stat.isDirectory()) throw new Error('下载目录不可用');
  return { directory, device: Number(stat.dev), inode: String(stat.ino) };
}

function validateDirectoryIdentity(identity, file) {
  try {
    const stat = fs.lstatSync(identity.directory, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || Number(stat.dev) !== identity.device
      || (identity.inode != null && String(stat.ino) !== String(identity.inode))
      || fs.realpathSync(identity.directory) !== identity.directory
      || fs.realpathSync(path.dirname(file)) !== identity.directory) throw new Error();
  } catch (_) { throw new Error('下载目录不可用或挂载已变化，已保留文件和任务记录；请确认原目录后重试'); }
}

/** Current regular-file identity as JSON-safe primitives, or null when absent. */
function deletionFileState(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
  if (!stat) return null;
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('下载目标不是普通文件，已保留文件和任务记录');
  return { ino: String(stat.ino), size: Number(stat.size), mtimeMs: Number(stat.mtimeMs) };
}

function sameFileState(before, now) {
  if (before === null) return now === null;
  return now !== null && before.ino === now.ino && before.size === now.size && before.mtimeMs === now.mtimeMs;
}

/** Capture each actual parent and file identity before an async boundary; inferred/legacy paths must not follow directory links. */
function deletionDirectory(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('文件路径无效，已保留文件和任务记录');
  const parent = path.dirname(path.resolve(file));
  const stat = fs.lstatSync(parent, { throwIfNoEntry: false, bigint: true });
  if (!stat) return null;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('下载目录是链接或无效目录，已保留文件和任务记录');
  const identity = { directory: fs.realpathSync(parent), parent, device: Number(stat.dev), inode: String(stat.ino) };
  // A task recorded before the download root moved keeps its own persisted
  // identity; it is authoritative even when the root resolves through an alias.
  const owner = downloadTasks.find(task => normalizePathKey(task.savePath) === normalizePathKey(file));
  if (owner?.directoryIdentity) {
    validateDirectoryIdentity(owner.directoryIdentity, file);
    return identity;
  }
  // Otherwise a user-selected root may itself have an alias; links below that
  // root may not redirect a scan/deletion.
  const root = mediaRoots().find(root => {
    const relative = path.relative(path.resolve(root), parent);
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  });
  const expected = root ? path.resolve(fs.realpathSync(root), path.relative(path.resolve(root), parent)) : parent;
  if (normalizePathKey(identity.directory) !== normalizePathKey(expected)) throw new Error('下载目录路径已变化，已保留文件和任务记录');
  return identity;
}

function snapshotDeletionState(paths) {
  const directories = new Map(), files = new Map();
  for (const file of paths.filter(Boolean)) {
    const parent = path.dirname(file);
    if (!directories.has(parent)) {
      let identity = null;
      try { identity = deletionDirectory(file); }
      catch (error) { directories.set(parent, error); }
      if (identity) directories.set(parent, identity);
    }
    if (directories.get(parent) instanceof Error) continue;
    // Track identity only for the final files; transient .enc.tmp family
    // members may legitimately change while a download is being stopped.
    if (!files.has(file)) files.set(file, deletionFileState(file));
    for (const family of episodeFilePaths(file)) {
      const familyParent = path.dirname(family);
      if (!directories.has(familyParent)) directories.set(familyParent, directories.get(parent));
    }
  }
  return file => {
    const selected = file ? [[path.dirname(file), directories.get(path.dirname(file))]] : [...directories];
    for (const [parent, identity] of selected) {
      if (identity instanceof Error) throw identity;
      if (!identity) {
        if (fs.lstatSync(parent, { throwIfNoEntry: false })) throw new Error('下载目录已变化，已保留文件和任务记录');
        continue;
      }
      validateDirectoryIdentity(identity, path.join(identity.parent, 'directory-check'));
    }
    if (file) {
      if (files.has(file) && !sameFileState(files.get(file), deletionFileState(file)))
        throw new Error('文件已变化，已保留文件和任务记录');
    } else {
      for (const [watched, before] of files) {
        if (!sameFileState(before, deletionFileState(watched))) throw new Error('文件已变化，已保留文件和任务记录');
      }
    }
  };
}

function mediaRoots() {
  const roots = [];
  try {
    const root = String(getCurrentSettings().root || '').trim();
    if (root) roots.push(root);
  } catch (_) {}
  try {
    const downloads = app.getPath('downloads');
    if (downloads) roots.push(downloads);
  } catch (_) {}
  return roots;
}

function isInsideMediaRoot(target) {
  return mediaRoots().some((root) => pathInside(root, target));
}

function isRecordedMediaFile(target, episode) {
  try {
    if (!fs.lstatSync(target).isFile()) return false;
    const matches = (recorded, dir) => typeof recorded === 'string'
      && path.relative(path.resolve(recorded), path.resolve(target)) === ''
      && pathInside(dir || path.dirname(recorded), target);
    if (downloadTasks.some(task => matches(task.savePath, task.customDir)
      && (!episode || (hasCompleteTaskFile(task)
        && String(task.hongguoInfo?.series_id) === String(episode.seriesId)
        && Number(task.hongguoInfo?.vid_index) === Number(episode.vidIndex)
        && (!episode.vid || String(task.hongguoInfo?.vid) === String(episode.vid)))))) return true;
    return !episode && mergeTasks.some(task => matches(task.output));
  } catch (_) { return false; }
}

function isLocalMediaAuthorized(target) {
  const resolved = path.resolve(String(target || ''));
  try {
    const stat = fs.lstatSync(resolved);
    if (!stat.isFile() || stat.isSymbolicLink()) return false;
    const real = fs.realpathSync(resolved);
    // A capability may outlive a file replacement. Refuse symlink/path
    // substitution rather than serving the replacement target.
    const samePath = process.platform === 'win32'
      ? real.toLowerCase() === resolved.toLowerCase()
      : real === resolved;
    if (!samePath) return false;
  } catch (_) { return false; }
  if (isInsideMediaRoot(resolved) || isRecordedMediaFile(resolved)) return true;
  try {
    return !!compatDir && pathInside(compatDir, resolved);
  } catch (_) { return false; }
}

// 只定位下载目录或已登记媒体，不用 openPath，避免把缺失路径的父级当成可执行文件启动。
ipcMain.handle('show-in-folder', async (event, filePath) => {
  try {
    if (typeof filePath !== 'string' || !filePath.trim()) return { success: false, error: '缺少路径' };
    const resolved = path.resolve(filePath);
    const recorded = isRecordedMediaFile(resolved);
    if (!isInsideMediaRoot(resolved) && !recorded) return { success: false, error: '只能打开下载目录中的文件' };
    let target = resolved;
    if (!fs.existsSync(target)) target = path.dirname(resolved);
    if ((!isInsideMediaRoot(target) && !recorded) || !fs.existsSync(target)) return { success: false, error: '路径不存在' };
    const stat = fs.statSync(target);
    if (!stat.isFile() && !stat.isDirectory()) return { success: false, error: '路径不存在' };
    shell.showItemInFolder(target);
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('open-episode-external', async (_event, seriesId, vidIndex) => {
  try {
    const task = downloadTasks.find(item => item.status === 'completed'
      && String(item.hongguoInfo?.series_id) === String(seriesId)
      && Number(item.hongguoInfo?.vid_index) === Number(vidIndex) && hasCompleteTaskFile(item));
    if (!task || !/\.mp4$/i.test(task.savePath)
      || !isRecordedMediaFile(task.savePath, { seriesId, vidIndex, vid: task.hongguoInfo.vid })) {
      return { success: false, error: '请先完整下载本集，再使用系统播放器打开' };
    }
    const error = await shell.openPath(task.savePath);
    return error ? { success: false, error: '无法打开系统播放器，请检查 MP4 的默认打开方式' } : { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('get-merge-tasks', async () => mergeTasks.map(({ child, ...rest }) => rest));

function seriesDownloadDir(root, seriesId, seriesTitle) {
  const title = sanitizeFolderName(seriesTitle) || '未命名短剧';
  const suffix = createHash('sha256').update(String(seriesId)).digest('hex').slice(0, 12);
  const sourceDir = String(seriesId).startsWith('xifan:') ? '西饭短剧' : '红果短剧';
  return path.join(root, sourceDir, `${title}-${suffix}`);
}

/** 找到某剧在磁盘上的目录（优先用任务记录，其次按标题推导） */
function resolveSeriesDir(seriesId, seriesTitle, covers) {
  const fromTask = covers.find((t) => t.customDir && fs.existsSync(t.customDir));
  if (fromTask) return fromTask.customDir;
  const fromFile = covers.find(t => t.savePath && fs.existsSync(path.dirname(t.savePath)));
  if (fromFile) return path.dirname(fromFile.savePath);
  const settings = getCurrentSettings();
  const root = (settings.root && String(settings.root).trim()) ? String(settings.root).trim() : app.getPath('downloads');
  const guess = seriesDownloadDir(root, seriesId, seriesTitle);
  if (fs.existsSync(guess)) return guess;
  // Older versions used title-only directories. Reuse only when ownership is unambiguous.
  if (!/^(xifan|custom):/.test(String(seriesId))) {
    const title = sanitizeFolderName(seriesTitle) || '未命名短剧';
    const owners = seriesRegistry.filter(s => sanitizeFolderName(s.series_title) === title);
    const legacy = path.join(root, '红果短剧', title);
    if (owners.length <= 1 && fs.existsSync(legacy)) return legacy;
  }
  return null;
}

function hasCompleteTaskFile(task) {
  if (!task?.savePath || task.pathConflict) return false;
  if (downloadTasks.some(other => other !== task && other.savePath === task.savePath && String(other.hongguoInfo?.vid) !== String(task.hongguoInfo?.vid))) return false;
  try { const stat = fs.statSync(task.savePath); return stat.isFile() && stat.size > 1024 * 100; }
  catch (_) { return false; }
}

function repairTaskDestination(task) {
  const conflicts = downloadTasks.filter(other => other !== task && other.savePath === task.savePath && String(other.hongguoInfo?.vid) !== String(task.hongguoInfo?.vid));
  if (conflicts.length) for (const item of [task, ...conflicts]) item.pathConflict = true;
  if (!task.pathConflict) return;
  if (task.nasDestination) return;
  const settings = getCurrentSettings(), info = task.hongguoInfo || {};
  task.customDir = seriesDownloadDir(settings.root || app.getPath('downloads'), info.series_id, info.series_title);
  try {
    const filename = uniqueEpisodeFilename(settings, info.series_title, { vid_index: info.vid_index, title: info.ep_title });
    const suffix = createHash('sha256').update(String(info.vid)).digest('hex').slice(0, 8);
    task.filename = filename.replace(/\.mp4$/, `-${suffix}.mp4`);
    task.savePath = path.join(task.customDir, task.filename);
  } catch (_) {
    // A malformed legacy record keeps its conflict flag instead of being
    // silently rewritten; downloads stay blocked for it.
    return;
  }
  if (task.directoryIdentity && path.resolve(task.customDir) !== path.resolve(task.directoryIdentity.directory)) delete task.directoryIdentity;
  task.pathConflict = false;
}

function uniqueEpisodeFilename(settings, title, episode) {
  const value = episode?.vid_index, number = Number(value);
  if (!['string', 'number'].includes(typeof value) || !Number.isSafeInteger(number) || number < 1)
    throw new Error('分集编号无效');
  const index = String(number).padStart(3, '0');
  const format = settings.name_format || '';
  const rendered = renderName(format, title, number, episode.title) || sanitizeFolderName(title) || '未命名短剧';
  return `${rendered}${/集数|vid_index/.test(format) ? '' : `_第${index}集`}.mp4`;
}

function episodeFilePaths(file) {
  return [file, file + '.enc.tmp', file + '.enc.tmp.decoded'];
}

function ownsEpisodeFiles(file, owners) {
  const paths = new Set(episodeFilePaths(file));
  return !downloadTasks.some(task => paths.has(task.savePath) && !owners.includes(task))
    && !mergeTasks.some(task => paths.has(task.output));
}

/**
 * 组装合并顺序：只认磁盘上真实存在的文件（任务队列可能因为重复提交、
 * 手动删除、跨会话下载等原因与实际文件不一致）。
 * 有任务记录的按标题模板精确寻址；没有记录的按集号扫描目录兜底。
 */
function collectSeriesEpisodeFiles(seriesId, seriesTitle) {
  const sid = String(seriesId);
  const tasks = downloadTasks.filter(
    (t) => t.hongguoInfo && String(t.hongguoInfo.series_id) === sid && t.savePath
  );
  const dir = resolveSeriesDir(sid, seriesTitle, tasks);

  const byIndex = new Map(), checkedDirectories = new Map();
  let scanFailed = 0;
  const safeDirectory = file => {
    const parent = path.dirname(file);
    if (!checkedDirectories.has(parent)) {
      try { checkedDirectories.set(parent, !!deletionDirectory(file)); }
      catch (_) { checkedDirectories.set(parent, false); scanFailed = 1; }
    }
    return checkedDirectories.get(parent);
  };
  const exists = (p) => {
    try { const stat = fs.lstatSync(p); return stat.isFile() && !stat.isSymbolicLink() && stat.size > 1024 * 100; }
    catch (_) { return false; }
  };

  // 1) 任务记录优先（命名模板可能与默认不同）
  for (const t of tasks) {
    if (!safeDirectory(t.savePath) || !exists(t.savePath) || !hasCompleteTaskFile(t) || !ownsEpisodeFiles(t.savePath, tasks)) continue;
    const idx = Number(t.hongguoInfo.vid_index) || 0;
    if (!idx) continue;
    const prev = byIndex.get(idx);
    if (!prev || (t.startTime || 0) > (prev.startTime || 0)) {
      byIndex.set(idx, { vid_index: idx, startTime: t.startTime || 0, path: t.savePath, filename: t.filename || path.basename(t.savePath) });
    }
  }

  // 2) 目录扫描兜底：把目录里符合命名规律的剧集文件按集号补进来。
  //    不依赖「已登记的分集」——磁盘上可能存在没有任务记录的孤儿文件
  //    （跨会话下载、任务被清理等），这些同样应该合并进去。
  const sharedDirectory = dir && (downloadTasks.some(task => String(task.hongguoInfo?.series_id) !== sid && task.savePath && path.dirname(task.savePath) === dir)
    || mergeTasks.some(task => String(task.seriesId) !== sid && task.output && path.dirname(task.output) === dir));
  const registeredPaths = new Set([...downloadTasks.map(task => task.savePath), ...mergeTasks.map(task => task.output)].filter(Boolean));
  const episodePaths = new Set(tasks.map(task => task.savePath).filter(file => ownsEpisodeFiles(file, tasks)));
  const episodeNames = new Map();
  const formats = new Set([getCurrentSettings().name_format, '剧名 集数', '剧名 集数 标题', '剧名']);
  const entry = seriesRegistry.find(series => String(series.series_id) === sid);
  // 同名档案共用目录时，文件名无法证明归属，只信明确任务记录。
  const ambiguousTitle = sharedDirectory && (seriesRegistry.some(series => String(series.series_id) !== sid && sanitizeFolderName(series.series_title) === sanitizeFolderName(seriesTitle))
    || downloadTasks.some(task => String(task.hongguoInfo?.series_id) !== sid && task.savePath && path.dirname(task.savePath) === dir && sanitizeFolderName(task.hongguoInfo?.series_title || '') === sanitizeFolderName(seriesTitle)));
  if (!ambiguousTitle) for (const episode of entry?.episodes || []) {
    for (const name_format of formats) {
      if (sharedDirectory && !/剧名|\bseries_title\b/.test(name_format || '')) continue;
      // A legacy archive may contain an invalid episode index; skip name-based
      // matching for it instead of failing the whole scan.
      let rendered;
      try { rendered = uniqueEpisodeFilename({ name_format }, seriesTitle, episode); }
      catch (_) { continue; }
      episodeNames.set(rendered, Number(episode.vid_index));
    }
  }
  let names = [];
  if (dir && safeDirectory(path.join(dir, 'directory-check'))) {
    try { names = fs.readdirSync(dir); } catch (_) { scanFailed = 1; }
    for (const name of episodeNames.keys()) {
      const full = path.join(dir, name);
      if (ownsEpisodeFiles(full, tasks)) episodePaths.add(full);
    }
    const scanTitle = sanitizeFolderName(seriesTitle);
    for (const n of names) {
      if (!/\.mp4$/i.test(n) || n.includes('合集')) continue;
      const m = !sharedDirectory && n.match(/(\d{1,4})\.mp4$/i);
      // 目录兜底只认能证明属于本剧的文件：模板精确命中，或文件名含本剧标题。
      // 否则「花絮2.mp4」会被当成第 2 集，参与合并或被「看完自动删除」误删。
      const stem = sanitizeFolderName(n.replace(/\.mp4$/i, ''));
      // Require a filename boundary after the title. A short title such as
      // “春” must not claim “春日花絮2.mp4” as episode 2.
      const titled = !!scanTitle && (stem === scanTitle || stem.startsWith(`${scanTitle} `)
        || stem.startsWith(`${scanTitle}_`) || stem.startsWith(`${scanTitle}-`));
      const idx = episodeNames.get(n) || (m && titled ? parseInt(m[1], 10) : 0);
      if (!idx || byIndex.has(idx)) continue;
      const full = path.join(dir, n);
      if (registeredPaths.has(full) || !ownsEpisodeFiles(full, tasks)) continue;
      if (exists(full)) byIndex.set(idx, { vid_index: idx, path: full, filename: n });
    }
  }
  for (const episode of byIndex.values()) episodePaths.add(episode.path);
  const temporaryPaths = new Set();
  for (const file of episodePaths) {
    if (!isFileInUse(file)) { temporaryPaths.add(file + '.enc.tmp'); temporaryPaths.add(file + '.enc.tmp.decoded'); }
  }
  const foreignOutputs = new Set(mergeTasks.filter(task => String(task.seriesId) !== sid).map(task => task.output));
  const mergedPaths = new Set(mergeTasks.filter(task => String(task.seriesId) === sid && task.output && !foreignOutputs.has(task.output)
    && !downloadTasks.some(download => download.savePath === task.output)).map(task => task.output));
  const concatPaths = new Set();
  if (dir && !sharedDirectory) {
    const safeTitle = sanitizeFolderName(seriesTitle);
    for (const name of names) {
      const full = path.join(dir, name);
      if (!safeTitle || foreignOutputs.has(full) || downloadTasks.some(task => task.savePath === full)) continue;
      const stem = name.replace(/(?: \(\d+\))?\.mp4$/, '');
      if (name.endsWith('.mp4') && (stem === `${safeTitle}_合集` || stem === `${safeTitle} 合集`)) mergedPaths.add(full);
      if (name === `${safeTitle}.ffconcat.txt`) concatPaths.add(full);
    }
  }

  return {
    dir, sharedDirectory, episodeNames, episodePaths, temporaryPaths, mergedPaths, concatPaths, scanFailed,
    ordered: [...byIndex.values()].sort((a, b) => a.vid_index - b.vid_index),
  };
}

ipcMain.handle('merge-series', async (event, seriesId, outputName, options) => {
  try {
    if (mergeTempCleanup) await mergeTempCleanup;
    const sid = String(seriesId);
    const entry = seriesRegistry.find(s => String(s.series_id) === sid);
    const seriesTitle = entry?.series_title || downloadTasks.find(t => String(t.hongguoInfo?.series_id) === sid)?.hongguoInfo.series_title || '未命名短剧';
    const { dir, ordered } = collectSeriesEpisodeFiles(sid, seriesTitle);
    if (!ordered.length) return { success: false, error: '该剧还没有已下载完成的分集' };
    const ffmpegPath = resolveFfmpeg('ffmpeg'), ffprobePath = resolveFfmpeg('ffprobe');
    if (!ffmpegPath || !ffprobePath) return { success: false, error: '未找到完整 FFmpeg 工具，无法检查并合并分集' };
    if (mergeTasks.some(t => t.status === 'running')) return { success: false, error: '已有合并任务正在运行，请等待完成或先取消' };
    let precheckedInfos;
    if (options?.require1080 === true) {
      const below1080 = [];
      precheckedInfos = [];
      for (const episode of ordered) {
        let info;
        try { info = await probeVideoInfo(ffprobePath, episode.path, undefined, true); }
        catch (_) { info = null; }
        if (!info || !(info.w > 0) || !(info.h > 0)) {
          return { success: false, code: 'MERGE_1080_UNAVAILABLE',
            error: `第 ${episode.vid_index} 集视频信息读取失败，无法确认是否达到 1080P；请选择快速合并或兼容合并。` };
        }
        const quality = Math.min(info.w, info.h);
        precheckedInfos.push(info);
        if (quality < 1080) below1080.push({ index: episode.vid_index, quality, w: info.w, h: info.h });
      }
      if (below1080.length) {
        const shown = below1080.slice(0, 3).map(item => `第 ${item.index} 集实际为 ${item.quality}P（${item.w}×${item.h}）`).join('、');
        const more = below1080.length > 3 ? `…共 ${below1080.length} 集未达到 1080P` : `；共 ${below1080.length} 集未达到 1080P`;
        return { success: false, code: 'MERGE_1080_UNAVAILABLE', error: `${shown}${more}；请选择快速合并或兼容合并。` };
      }
      // Probing yields to other IPC requests; re-check before synchronously creating and saving a task.
      if (mergeTasks.some(t => t.status === 'running')) return { success: false, error: '已有合并任务正在运行，请等待完成或先取消' };
    }
    const outDir = dir || path.dirname(ordered[0].path);
    const baseName = outputName && String(outputName).trim() ? sanitizeFolderName(outputName) : `${sanitizeFolderName(seriesTitle)}_合集`;
    if (!baseName || baseName === '.' || baseName === '..') return { success: false, error: '请输入有效输出名称' };
    let output = path.join(outDir, `${baseName}.mp4`);
    for (let number = 2; fs.existsSync(output); number++) output = path.join(outDir, `${baseName} (${number}).mp4`);
    const totalBytes = ordered.reduce((sum, e) => sum + fs.statSync(e.path).size, 0);
    const id = 'merge_' + randomUUID();
    const task = { id, seriesId: sid, seriesTitle, output, outputName: path.basename(output), total: ordered.length,
      done: 0, checked: 0, progress: 0, status: 'running', stage: 'checking', stageText: '检查分集', totalBytes,
      totalDuration: 0, codecWarning: '', error: '', startTime: Date.now(), elapsedSeconds: 0, speed: 0, etaSeconds: null };
    mergeTasks.unshift(task);
    if (!saveMergeTasks()) { mergeTasks = mergeTasks.filter(t => t.id !== id); return { success: false, error: '无法保存合并任务，请检查存储错误提示后重试' }; }
    sendToRenderer('merge-task-added', { ...task });
    const { runMerge } = require('./src/native/merge-runner');
    const run = (async () => {
      try {
        await runMerge({ task, ordered, outDir, ffmpegPath, ffprobePath, probe: probeVideoInfo,
          precheckedInfos, pickEncoder: pickH264Encoder, compatible: !!options?.compatible,
          update: () => { const { child, ...data } = task; sendToRenderer('merge-progress', data); } });
      } catch (error) {
        task.status = task.cancelled ? 'stopped' : 'failed';
        task.stage = task.status; task.stageText = task.cancelled ? '已取消' : '合并失败';
        task.error = task.cancelled ? '已取消' : error.message;
      } finally {
        task.endTime = Date.now();
        if (!saveMergeTasks()) task.storageWarning = '合并记录未保存，导出文件状态请以磁盘为准';
        sendToRenderer(task.status === 'completed' ? 'merge-completed' : 'merge-failed', { id, path: output, error: task.error, verified: task.verified, storageWarning: task.storageWarning });
      }
    })().catch(error => console.error('[Merge] 任务通知失败:', error.message)).finally(() => mergeRuns.delete(id));
    mergeRuns.set(id, run);
    return { success: true, id, output, outputName: task.outputName, count: ordered.length, totalBytes, totalDuration: 0, codecWarning: '' };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('cancel-merge', async (event, id) => {
  const task = mergeTasks.find(m => m.id === id);
  if (!task) return { success: false, error: '任务不存在' };
  if (task.status !== 'running') return { success: false, error: '任务已结束' };
  task.cancelled = true;
  require('./src/native/merge-runner').stopMergeChildren(task);
  return { success: true };
});

ipcMain.handle('delete-merge-task', async (event, id) => {
  const task = mergeTasks.find(m => m.id === id);
  if (task?.status === 'running') return { success: false, error: '请先取消合并，再移除记录' };
  const previous = mergeTasks;
  mergeTasks = mergeTasks.filter(m => m.id !== id);
  if (!saveMergeTasks()) { mergeTasks = previous; return { success: false, error: '无法保存任务记录' }; }
  return { success: true };
});

function saveMergeTasks() {
  try { store.saveMergeTasks(mergeTasks.map(({ child, ...rest }) => rest)); return true; }
  catch (error) { console.error('[Merge] 保存任务失败:', error.message); return false; }
}

function loadMergeTasks() {
  try {
    mergeTasks = (store.getMergeTasks() || []).map(t => t.status === 'running'
      ? { ...t, status: 'stopped', stage: 'stopped', stageText: '已中断', error: '应用关闭时中断', endTime: Date.now() } : t);
  } catch (_) { mergeTasks = []; }
  const directories = [...new Set(mergeTasks.filter(task => typeof task.output === 'string' && path.isAbsolute(task.output)).map(task => path.dirname(task.output)))];
  mergeTempCleanup = require('./src/native/merge-runner').cleanupMergeTemps(directories)
    .catch(() => console.warn('[Merge] 部分遗留临时文件未能清理'))
    .finally(() => { mergeTempCleanup = null; });
}

/**
 * 播放页数据源：把「短剧档案」与「下载任务」合并成每集的可播放状态。
 * 判定可播的规则与下载跳过逻辑一致：文件存在且 > 100KB。
 * 由于解密文件是「先写 .enc.tmp、成功后改名 .mp4」，因此不会读到半成品。
 */
ipcMain.handle('get-series-episodes', async (event, seriesId, options = {}) => {
  try {
    const refreshLocalIndex = options?.refreshLocalIndex;
    if (refreshLocalIndex != null && (!Number.isSafeInteger(refreshLocalIndex) || refreshLocalIndex < 1 || refreshLocalIndex > 1000000)) {
      return { success: false, error: '重试分集编号无效' };
    }
    const sid = String(seriesId);
    const entry = seriesRegistry.find((s) => String(s.series_id) === sid);
    const tasks = downloadTasks.filter((t) => t.hongguoInfo && String(t.hongguoInfo.series_id) === sid);

    // 一集只保留一个任务（同 vid 重复提交时取最新的）
    const taskByIndex = new Map();
    for (const t of tasks) {
      const idx = Number(t.hongguoInfo.vid_index);
      const prev = taskByIndex.get(idx);
      if (!prev || (t.startTime || 0) > (prev.startTime || 0)) taskByIndex.set(idx, t);
    }

    const baseEpisodes =
      entry && entry.episodes.length
        ? entry.episodes
        : tasks.map((t) => ({
            vid: t.hongguoInfo.vid,
            vid_index: t.hongguoInfo.vid_index,
            title: t.hongguoInfo.ep_title || '',
          }));

    // 目录兜底：磁盘上可能存在没有任务记录的「孤儿」文件
    // （任务被清理、跨会话下载等），仅靠任务判断会把它们误报成「未下载」。
    const seriesTitle = (entry && entry.series_title) ||
      (tasks[0] && tasks[0].hongguoInfo.series_title) || '未命名短剧';
    let scannedByIndex = new Map();
    let seriesDir = null;
    try {
      const scanned = collectSeriesEpisodeFiles(sid, seriesTitle);
      seriesDir = scanned.dir;
      for (const e of scanned.ordered) scannedByIndex.set(Number(e.vid_index), e);
    } catch (_) {}

    const episodes = baseEpisodes
      .map((ep) => {
        const idx = Number(ep.vid_index);
        const t = taskByIndex.get(idx);
        let status = 'missing';
        let fileUrl = null;
        let progress = 0;
        let fileSize = 0;
        let savePath = null;

        if (t && t.savePath) {
          savePath = t.savePath;
          if (fs.existsSync(t.savePath)) {
            fileSize = fs.statSync(t.savePath).size;
          }
          if (hasCompleteTaskFile(t)) {
            status = 'completed';
            fileUrl = localPlayUrl(t.savePath, { refresh: idx === refreshLocalIndex });
          } else if (t.status === 'downloading') {
            status = 'downloading';
            progress = t.progress || 0;
          } else if (t.status === 'pending') {
            status = 'pending';
          } else {
            status = t.status === 'completed' ? 'missing' : t.status;
          }
        }

        // 任务缺失（或该任务没有可用文件）时，用磁盘扫描结果兜底
        if (status === 'missing') {
          const f = scannedByIndex.get(idx);
          if (f) {
            savePath = f.path;
            fileUrl = localPlayUrl(f.path, { refresh: idx === refreshLocalIndex });
            try { fileSize = fs.statSync(f.path).size; } catch (_) {}
            status = 'completed';
          }
        }

        return {
          vid: ep.vid,
          vid_index: idx,
          title: sid.startsWith('xifan:')
            ? require('./src/native/xifan').episodeDisplayTitle(sid, seriesTitle, ep.title || '') : ep.title || '',
          web_available: ep.web_available ?? null,
          locked: ep.locked === true,
          taskId: t ? t.id : null,
          error: t?.error || '',
          retryAt: t?.retryAt || null,
          actualQuality: t?.actualQuality || null,
          status,
          progress,
          fileSize,
          fileUrl,
          savePath,
        };
      })
      .sort((a, b) => a.vid_index - b.vid_index);

    const completedCount = episodes.filter((e) => e.status === 'completed').length;
    return {
      success: true,
      data: {
        series_id: sid,
        series_title: seriesTitle,
        cover: (entry && entry.cover) || '',
        seriesDir,
        web_accessible_episodes: entry?.web_accessible_episodes ?? null,
        total: episodes.length,
        completedCount,
        episodes,
      },
    };
  } catch (error) {
    console.error('[Player] 读取分集失败:', error.message);
    return { success: false, error: error.message };
  }
});

// Upload the current playback checkpoint to the signed-in account without blocking
// local progress saving. Nightly/normal launches create the service lazily only when
// an encrypted account session actually exists.
function syncAccountProgress(sid, series, vidIndex, currentTime, metadata) {
  try {
    if (!accountService && !fs.existsSync(path.join(app.getPath('userData'), 'account-session.bin'))) return;
    const episode = (series.episodes || []).find(item => Number(item.vid_index) === Number(vidIndex));
    if (!episode || !/^\d{1,30}$/.test(String(episode.vid))) return;
    const service = getAccountService();
    Promise.resolve(service.reportProgress({
      seriesId: sid, episodeId: String(episode.vid), vidIndex: Number(vidIndex),
      currentTime: Number(currentTime), duration: Number(metadata?.duration) || 0,
      episodeCount: Math.max(Number(series.total) || 0, (series.episodes || []).length),
      updatedAt: Date.now(), ended: metadata?.ended === true,
    }, { force: metadata?.ended === true })).then(result => {
      if (result?.success === false) console.warn('[Account] 播放进度同步失败:', result.errorCode || '');
    }).catch(() => {});
  } catch (error) {
    console.warn('[Account] 播放进度同步暂不可用:', error.message);
  }
}

// 断点续播
ipcMain.handle('save-playback-position', async (event, seriesId, vidIndex, currentTime, metadata) => {  try {
    const map = store.getPlayback() || {};
    const sid = String(seriesId);
    const series = seriesRegistry.find(item => String(item.series_id) === sid);
    if (!series) return { success: false, error: '未找到短剧档案' };
    map[sid] = watchHistory.recordPlayback(map[sid], series, Number(vidIndex), Number(currentTime), Date.now(), metadata);
    store.savePlayback(map);
    syncAccountProgress(sid, series, Number(vidIndex), Number(currentTime), metadata);
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('get-playback-position', async (event, seriesId) => {
  const sid = String(seriesId);
  const accountResume = accountResumePositions.get(sid);
  if (accountResume) {
    accountResumePositions.delete(sid);
    return accountResume;
  }
  const map = store.getPlayback() || {};
  return map[sid] || null;
});

function navigateToPlayer(payload) {
  sendToRenderer('navigate', {
    page: 'player',
    payload: {
      seriesId: payload?.seriesId ? String(payload.seriesId) : '',
      vidIndex: Number(payload?.vidIndex) || 0,
      resume: payload?.resume === true,
    },
  });
  return { success: true };
}

/**
 * 从「浏览」页点播：切到播放页并选中该剧。
 * 主进程只负责发导航指令，具体的剧集状态由渲染层拉取，避免重复维护一份数据。
 */
ipcMain.handle('play-series', async (event, payload) => {
  const { seriesId, vidIndex } = payload || {};
  const entry = seriesRegistry.find(item => String(item.series_id) === String(seriesId));
  if (!entry) return { success: false, code: 'SERIES_NOT_FOUND', error: '未找到短剧档案，请重新打开详情' };
  if (entry.dismissed) {
    const wasForgotten = entry.forgotten;
    try { entry.dismissed = false; entry.forgotten = false; saveSeriesRegistry(); }
    catch (error) { entry.dismissed = true; entry.forgotten = wasForgotten; return { success: false, error: error.message }; }
  }
  return navigateToPlayer({ seriesId, vidIndex, resume: payload?.resume === true });
});

// ===== 在线播放 =====
function playbackQuality(value = 'auto', vid = '') {
  if (!['auto', '720p', '1080p'].includes(value)) throw new Error('在线播放清晰度无效，请选择自动、720p 或 1080p');
  if (value !== 'auto' && /^(xifan|custom):/.test(String(vid))) throw new Error('此来源暂不支持指定在线播放清晰度，请选择自动');
  return value;
}

function onlineCacheKey(vid, quality = 'auto', allowLowerQuality = false) {
  return quality === 'auto' ? String(vid) : `${vid}:${quality}${allowLowerQuality ? ':lower-quality' : ''}`;
}


/** Only a single valid byte range is supported; malformed/unsatisfiable => 416. */
function mediaRange(range, size) {
  if (!range) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) return false;
  let start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  let end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return false;
  return { start, end };
}

function bufferedMediaResponse(request, buffer) {
  const range = mediaRange(request.headers.get('range'), buffer.length);
  if (range === false) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${buffer.length}` } });
  const { start, end } = range || { start: 0, end: buffer.length - 1 };
  const headers = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1) };
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${buffer.length}`;
  return new Response(request.method === 'HEAD' ? null : buffer.subarray(start, end + 1), { status: range ? 206 : 200, headers });
}

/** Same media headers and cancellation apply to download and playback. */
async function requestMedia(playInfo, options = {}) {
  if (isMediaExpired(playInfo)) throw Object.assign(new Error('视频地址已过期，请重新获取片源'), {
    code: 'MEDIA_URL_EXPIRED', faultCode: 'MEDIA_URL_EXPIRED', mediaRetryable: true,
  });
  const url = new URL(playInfo.url);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('无效播放地址');
  checkCustomAccess(playInfo.vid);
  const custom = playInfo.source === 'custom';
  const web = playInfo.source === 'web';
  const config = { method: 'GET', url: url.href, responseType: 'stream', timeout: 60000, ...options,
    ...((web || custom) ? require('./src/native/web-media-guard').webMediaRequestOptions(url.href) : {}),
    headers: { 'User-Agent': playInfo.userAgent || (web ? hongguo.WEB_UA : hongguo.UA), 'Accept-Encoding': 'identity',
      ...((playInfo.referer || web) ? { Referer: playInfo.referer || hongguo.WEB_REFERER } : {}), ...options.headers } };
  let response;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { response = await axios(config); break; }
    catch (error) {
      error.response?.data?.destroy?.();
      const status = error.response?.status;
      const cancelled = config.signal?.aborted || config.cancelToken?.reason || axios.isCancel(error);
      if (!cancelled && (error.code === 'ERR_WEB_MEDIA_ADDRESS' || error.cause?.code === 'ERR_WEB_MEDIA_ADDRESS')) {
        hongguo.markWebMediaFailure?.(playInfo);
        throw Object.assign(mediaTransferError('官网片源地址不安全，正在尝试其他片源'), { code: 'ERR_WEB_MEDIA_ADDRESS' });
      }
      const appSource = ['app', 'api'].includes(playInfo.source);
      const retryable = web ? [404, 410].includes(status) || status >= 500 && status <= 599 : appSource && status === 403;
      if (!cancelled && attempt === 0 && retryable) {
        if (['app', 'api'].includes(playInfo.source) && config.headers.Referer) delete config.headers.Referer;
        else if (['app', 'api'].includes(playInfo.source) && !config.headers.Referer) config.headers.Referer = hongguo.VIDEO_REFERER;
        continue;
      }
      if (!cancelled && config.method === 'GET' && (retryable || status === 403)) hongguo.markWebMediaFailure?.(playInfo);
      if (!cancelled && status) {
        const failure = new Error(`片源请求失败（HTTP ${status}），请重新连接片源`);
        failure.mediaRetryable = [404, 408, 410].includes(status) || appSource && status === 403 || status >= 500 && status <= 599;
        failure.mediaStatus = status;
        failure.faultCode = classifyPlaybackError(failure, { stage: 'media', expiresAt: playInfo.expiresAt || 0 });
        throw failure;
      }
      throw error;
    }
  }
  if ([200, 206].includes(response.status) && /(?:text\/html|application\/json)/i.test(response.headers['content-type'] || '')) {
    response.data.destroy();
    throw mediaTransferError('片源返回了错误页面，请重新获取片源');
  }
  if ([200, 206].includes(response.status)) {
    const mime = String(response.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
    if (/^(?:application|audio)\/(?:vnd\.apple\.mpegurl|x-mpegurl|mpegurl)$/.test(mime)) {
      playInfo.format = 'hls';
    } else if (mime === 'application/dash+xml' || playInfo.format === 'dash') {
      response.data.destroy();
      throw Object.assign(new Error('当前播放器尚未支持此 DASH 片源'), {
        code: 'UNSUPPORTED_MEDIA_FORMAT', faultCode: 'MEDIA_FORMAT_UNSUPPORTED', stage: 'media', mediaRetryable: false,
      });
    }
  }
  if (config.method === 'GET' && !config.headers.Range && response.status === 206) {
    const range = /^bytes 0-(\d+)\/(\d+)$/.exec(response.headers['content-range'] || '');
    if (!range || Number(range[1]) + 1 !== Number(range[2])) {
      response.data.destroy();
      throw mediaTransferError('视频响应不完整，请重新获取片源');
    }
    response.headers['content-length'] = range[2];
  }
  return response;
}

function mediaTransferError(message) {
  return Object.assign(new Error(message), { code: 'MEDIA_TRANSFER_ERROR', mediaRetryable: true });
}

const MEDIA_IDLE_TIMEOUT_MS = 30 * 1000;

/**
 * 响应体空闲看门狗。
 *
 * axios 的 timeout 在 responseType:'stream' 下只保护到首字节：拿到响应头即 settle 并把
 * isDone 置真，此后 socket 的 timeout 事件进入 handleTimeout 会直接 return。
 * 因此 CDN 发完响应头就不再出数据时，pipeline / for-await 会永久挂起——播放器停在
 * 「准备中」、下载任务停在 downloading。这里按 1s 采样已读字节数，连续 idleMs 无增长
 * 就销毁流并抛出可重试错误，让上层进入正常的失败/重试分支。
 */
function guardMediaIdle(stream, idleMs = MEDIA_IDLE_TIMEOUT_MS) {
  if (!stream || typeof stream.on !== 'function' || typeof setTimeout !== 'function') return () => {};
  const sample = () => {
    try { return Number(stream.socket?.bytesRead ?? stream.bytesRead ?? 0) || 0; }
    catch (_) { return 0; }
  };
  let last = sample(), lastAt = Date.now(), timer = null, stopped = false;
  const stop = () => {
    stopped = true;
    if (timer) { clearTimeout(timer); timer = null; }
  };
  const done = () => stop();
  const tick = () => {
    timer = null;
    if (stopped || stream.destroyed || stream.readableEnded) { stop(); return; }
    const current = sample();
    if (current !== last) { last = current; lastAt = Date.now(); timer = setTimeout(tick, 1000); timer.unref?.(); return; }
    if (Date.now() - lastAt < idleMs) { timer = setTimeout(tick, 1000); timer.unref?.(); return; }
    stop();
    const error = mediaTransferError('视频数据传输中断，请重试');
    try { stream.destroy(error); } catch (_) { try { stream.destroy(); } catch (_) {} }
  };
  timer = setTimeout(tick, 1000);
  timer.unref?.();
  stream.once('end', done);
  stream.once('close', done);
  stream.once('error', done);
  return () => {
    stop();
    stream.removeListener('end', done);
    stream.removeListener('close', done);
    stream.removeListener('error', done);
  };
}

function awaitMediaOperation(promise, signal, timeout = 0) {
  return new Promise((resolve, reject) => {
    let timer;
    const finish = (settle, value) => {
      clearTimeout(timer); signal.removeEventListener('abort', abort); settle(value);
    };
    const abort = () => finish(reject, Object.assign(new Error('已取消媒体请求'), { code: 'ERR_CANCELED' }));
    if (timeout) timer = setTimeout(() => finish(reject, mediaTransferError('获取片源超时，请稍后重试')), timeout);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    // The shared provider may finish later; only this consumer's wait is cancelled.
    Promise.resolve(promise).then(value => finish(resolve, value), error => finish(reject, error));
  });
}

/** Retry the complete operation so a broken body never counts as a successful download. */
function playbackHttpStatus(value) {
  const status = Number(value?.httpStatus || value?.status || value?.mediaStatus || value?.response?.status);
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0;
}

function attemptPlaybackDiagnostics(requestId, value) {
  return sanitizePlaybackDiagnostics({ ...(value || {}), ...(hongguo.playbackDiagnostics?.attempt?.(requestId) || {}) });
}

async function withMediaRecovery(vid, seriesId, options, consume) {
  if (/^hema:/.test(String(vid)) || /^hema:/.test(String(seriesId || ''))) throw new Error('河马来源已移除');
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener('abort', abort, { once: true });
  options.cancelToken?.subscribe(abort);
  let budgetExpired = false;
  const budgetTimer = setTimeout(() => { budgetExpired = true; controller.abort(); options.onBudgetExceeded?.(); }, options.budgetMs || 90000);
  budgetTimer.unref?.();
  const cancelled = () => {
    options.cancelToken?.throwIfRequested();
    if (budgetExpired) throw Object.assign(new Error('播放恢复超时，请重试'), { code: 'ETIMEDOUT', faultCode: 'NETWORK_TIMEOUT' });
    if (options.signal?.aborted || controller.signal.aborted) throw Object.assign(new Error('已取消媒体请求'), { code: 'ERR_CANCELED' });
  };
  const hongguoId = /^\d{1,30}$/.test(String(vid));
  const diagnosticRequestId = () => typeof options.getRequestId === 'function' ? options.getRequestId() : options.requestId || '';
  // Refresh only known provider identities. Every lookup below rechecks that provider's
  // current episode access; an old URL never authorizes a newly locked episode.
  const refreshable = hongguoId
    || /^xifan:[a-zA-Z0-9_-]{1,200}:[a-zA-Z0-9_-]{1,200}:[a-zA-Z0-9_-]{1,200}$/.test(String(vid))
    || /^custom:[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}:\d{1,30}:\d{1,5}:\d{1,5}$/i.test(String(vid));
  const accessRefused = error => ['ACCOUNT_EXPIRED', 'ACCOUNT_UNAUTHORIZED', 'API_RATE_LIMITED', 'API_FORBIDDEN'].includes(error?.faultCode)
    || Number(error?.mediaStatus || error?.status || error?.response?.status) === 429
    || error?.faultCode !== 'MEDIA_URL_EXPIRED' && (!hongguoId || !error?.mediaRetryable)
      && [401, 403].includes(Number(error?.mediaStatus || error?.status || error?.response?.status));
  const recoverable = error => !accessRefused(error) && (error?.code === 'SOURCE_UNAVAILABLE'
    ? sourceFailureIsTransient(error)
    : error?.mediaRetryable || error?.code === 'MEDIA_DECODE_ERROR'
      || ['ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'EPIPE', 'ERR_BAD_RESPONSE', 'ERR_STREAM_PREMATURE_CLOSE', 'EAI_AGAIN'].includes(error?.code));
  const rounds = options.recover !== false && refreshable ? 3 : 1;
  let lastError, decodeFailure, transfers = 0, playbackDiagnostics = null;
  const reportDiagnostics = () => {
    if (!playbackDiagnostics) return;
    try { options.onDiagnostics?.(playbackDiagnostics); } catch (_) {}
  };
  const retainRouteHistory = value => sanitizePlaybackDiagnostics({
    ...value,
    routes: [...(playbackDiagnostics?.routes || []), ...(value?.routes || value?.sourceTrace || [])],
  });
  const attachDiagnostics = error => {
    if (error && typeof error === 'object' && playbackDiagnostics) error.playbackDiagnostics = playbackDiagnostics;
    reportDiagnostics();
    return error;
  };
  try {
    for (let round = 0; round < rounds; round++) {
      cancelled();
      if (round) {
        let timer;
        try { await awaitMediaOperation(new Promise(resolve => { timer = setTimeout(resolve, round * 500); }), controller.signal); }
        finally { clearTimeout(timer); }
      }
      cancelled();
      let info;
      try {
        info = !round && options.playInfo || await awaitMediaOperation(hongguo.fetchPlayUrlSingle(vid, seriesId,
          { quality: options.quality, allowLowerQuality: options.allowLowerQuality, force: options.force || round > 0,
            signal: controller.signal, getRequestId: diagnosticRequestId }), controller.signal, 30000);
      } catch (error) {
        cancelled();
        if (error?.routeTrace) playbackDiagnostics = retainRouteHistory(sanitizePlaybackDiagnostics({
          sourceTrace: error.routeTrace, stage: error.stage || 'source', code: error.code,
          faultCode: error.faultCode, httpStatus: playbackHttpStatus(error),
        }));
        attachDiagnostics(error);
        if (!recoverable(error)) throw error;
        lastError = error;
        continue;
      }
      cancelled();
      playbackDiagnostics = retainRouteHistory(sanitizePlaybackDiagnostics({
        source: info?.source,
        sourceTrace: info?.routeTrace,
        stage: info?.stage || 'source',
        httpStatus: playbackHttpStatus(info),
      }));
      reportDiagnostics();
      if (!info?.url) {
        lastError = Object.assign(new Error(info?.error || '未获取到有效播放地址'), { code: info?.code,
          faultCode: info?.faultCode, sources: info?.sources, stage: info?.stage || 'source',
          status: playbackHttpStatus(info), httpStatus: playbackHttpStatus(info) });
        lastError.playbackDiagnostics = sanitizePlaybackDiagnostics({
          source: info?.source, routes: playbackDiagnostics.routes, stage: lastError.stage, code: info?.code,
          faultCode: info?.faultCode, httpStatus: playbackHttpStatus(info),
        });
        playbackDiagnostics = lastError.playbackDiagnostics;
        reportDiagnostics();
        if (info?.faultCode || !recoverable(lastError) || info?.locked) throw lastError;
        continue;
      }
      const seen = new Set();
      for (const candidate of [info, ...(options.recover === false ? [] : info.variants || info.candidates || [])]) {
        const identity = JSON.stringify([candidate.url, candidate.contentKey, candidate.spadeA, candidate.userAgent, candidate.referer]);
        if (!candidate.url || seen.has(identity)) continue;
        seen.add(identity);
        cancelled();
        transfers++;
        const candidateSource = candidate.source || info.source || 'unknown';
        playbackDiagnostics = updatePlaybackRoute(playbackDiagnostics, candidateSource, {
          status: 'address-found', mediaAddress: true, mediaRead: 'unknown', code: '',
        }, { stage: 'media', source: candidateSource, mediaRead: 'unknown', code: '', faultCode: '' });
        reportDiagnostics();
        try {
          // Cancellation releases this reader promptly; cleanup still protects quit and installation.
          const operation = trackOnlineWork(controller, Promise.resolve().then(() => consume(candidate, controller.signal)));
          const value = await awaitMediaOperation(operation, controller.signal);
          cancelled();
          const streaming = !!value?.playInfo;
          const isResponse = typeof Response === 'function' && value instanceof Response;
          const mediaRead = streaming || isResponse ? 'not-requested'
            : Buffer.isBuffer(value) || value?.complete === true ? 'complete' : 'partial';
          playbackDiagnostics = updatePlaybackRoute(playbackDiagnostics, candidateSource, {
            status: streaming || isResponse ? 'address-found' : 'ready', mediaRead, code: '',
          }, { stage: streaming ? 'source' : 'media', source: candidateSource,
            mediaRead, code: '', faultCode: '' });
          reportDiagnostics();
          if (value && typeof value === 'object' && !Buffer.isBuffer(value)
            && (Object.hasOwn(value, 'quality') || value.playInfo || value.complete === true)) {
            value.playbackSource = candidateSource;
            value.playbackDiagnostics = playbackDiagnostics;
          }
          return value;
        } catch (error) {
          cancelled();
          error.faultCode ||= classifyPlaybackError(error, { stage: error?.stage || (error?.code === 'MEDIA_DECODE_ERROR' ? 'decode' : 'media'), expiresAt: candidate.expiresAt || 0 });
          const status = Number(error?.mediaStatus || error?.status || error?.response?.status);
          const failureCode = safeCode(error?.code) || (status >= 300 && status <= 599 ? `HTTP_${status}` : '');
          const failedStage = error.stage || (error?.code === 'MEDIA_DECODE_ERROR' ? 'decode' : 'media');
          error.stage = failedStage;
          playbackDiagnostics = updatePlaybackRoute(playbackDiagnostics, candidateSource, {
            status: 'media-failed',
            mediaRead: playbackDiagnostics?.mediaRead === 'partial' ? 'partial' : 'failed',
            ...(error?.code === 'MEDIA_DECODE_ERROR' ? { mediaDecoded: 'failed' } : {}),
            code: failureCode,
          }, { stage: failedStage, source: candidateSource,
            mediaRead: playbackDiagnostics?.mediaRead === 'partial' ? 'partial' : 'failed', code: failureCode });
          attachDiagnostics(error);
          // A provider's explicit denial cannot be repaired by changing lines or quality.
          if (accessRefused(error)) throw error;
          // Local storage/security failures cannot be repaired by trying a lower-quality video.
          const terminal = error?.path || error?.dest
            || /^(?:EACCES|EPERM|ENOSPC|EDQUOT|EROFS|EIO|ENOENT|EEXIST|ENOTDIR|EISDIR|EMFILE|ENFILE|EBUSY|ENAMETOOLONG|EMLINK|EFBIG|LOCAL_MEDIA_TOOL_ERROR|SECURITY_BLOCKED|ERR_WEB_MEDIA_ADDRESS)$/.test(error?.code);
          if (options.allowLowerQuality && terminal || (!recoverable(error) && !options.allowLowerQuality)) throw error;
          lastError = error;
          hongguo.playbackDiagnostics?.record({ requestId: diagnosticRequestId(), event: 'recovery', faultCode: error.faultCode, stage: 'media' });
          // A bad Web body changes source priority; retry lookup before giving up on App recovery.
          if (error?.code === 'MEDIA_DECODE_ERROR' && candidate.source !== 'web') decodeFailure = error;
          hongguo.markWebMediaFailure?.(candidate);
          if (transfers >= 4 && (!options.allowLowerQuality || !hongguoId)) throw lastError;
          // Reserve a transfer for a newly resolved address rather than spending
          // the whole budget on stale third-party lines from the first lookup.
          if (!hongguoId && round === 0 && rounds > 1 && transfers >= 3) break;
        }
      }
      if (decodeFailure) throw attachDiagnostics(decodeFailure);
    }
    throw attachDiagnostics(lastError);
  } finally {
    clearTimeout(budgetTimer);
    options.signal?.removeEventListener('abort', abort);
    options.cancelToken?.unsubscribe(abort);
  }
}

/** Proxy only addresses resolved by our native provider, never renderer-supplied URLs. */
function mediaWithCors(handler) {
  return async request => {
    const headers = mediaAccess.corsHeaders(request);
    if (!headers) return new Response('forbidden origin', { status: 403 });
    const response = await handler(request);
    for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
    return response;
  };
}

function diskMediaResponse(request,entry,session) {
  const range = mediaRange(request.headers.get('range'),entry.size);
  if (range === false) return new Response(null,{status:416,headers:{'Content-Range':`bytes */${entry.size}`}});
  const {start,end} = range || {start:0,end:entry.size-1};
  const headers = {'Content-Type':'video/mp4','Accept-Ranges':'bytes','Content-Length':String(end-start+1)};
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${entry.size}`;
  if (request.method === 'HEAD') return new Response(null,{status:range?206:200,headers});
  const reader = fs.createReadStream(entry.filePath,{start,end}), controller = new AbortController();
  entry.disk.readers = (entry.disk.readers || 0) + 1;
  const abort = () => controller.abort();
  controller.signal.addEventListener('abort',() => reader.destroy());
  session.requests.add(controller); request.signal.addEventListener('abort',abort,{once:true});
  reader.once('close',() => {
    session.requests.delete(controller); request.signal.removeEventListener('abort',abort);
    entry.disk.readers--; disposeOnlineDisk(entry);
  });
  trackOnlineWork(controller, new Promise(resolve => reader.once('close', resolve)));
  if (request.signal.aborted) abort();
  return new Response(Readable.toWeb(reader),{status:range?206:200,headers});
}

function registerStreamProtocol() {
  protocol.handle(STREAM_SCHEME, mediaWithCors(async (request) => {
    const url = new URL(request.url);
    const id = url.pathname.replace(/^\/+/, '');
    const session = url.hostname === 'play' && onlineSessions.get(id);
    if (!session || !session.entry) return new Response('not ready', { status: 404 });
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
    const entry = session.entry;
    try { checkCustomAccess(session.vid); } catch (_) { releaseOnlineSession(id); return new Response('source disabled',{status:403}); }
    if (entry.filePath) return diskMediaResponse(request,entry,session);
    entry.lastUsed = Date.now();
    if (entry.buffer) {
      if (session.mediaStarted && entry.mediaIdentity && session.mediaIdentity !== entry.mediaIdentity) return new Response('media changed', { status: 502 });
      return bufferedMediaResponse(request, entry.buffer);
    }
    const range = request.headers.get('range');
    if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) return new Response(null, { status: 416 });
    const controller = new AbortController();
    session.requests.add(controller);
    const abort = () => controller.abort();
    request.signal.addEventListener('abort', abort, { once: true });
    if (request.signal.aborted) abort();
    const cleanup = () => { session.requests.delete(controller); request.signal.removeEventListener('abort', abort); };
    const publishPlaybackDiagnostics = (diagnostics, terminalFailure = false) => {
      // Native recovery owns intermediate failures; only a final body failure may restart the player.
      entry.playbackDiagnostics = sanitizePlaybackDiagnostics(terminalFailure ? diagnostics : { ...diagnostics, code: '', faultCode: '' });
      const faultCode = terminalFailure
        ? classifyPlaybackError(diagnostics, { stage: diagnostics.stage, expiresAt: entry.playInfo?.expiresAt || 0 }) || 'CDN_UNAVAILABLE'
        : '';
      hongguo.playbackDiagnostics?.record({ requestId: session.requestId, event: faultCode ? 'failure' : 'media-state', faultCode,
        code: diagnostics.code, httpStatus: diagnostics.httpStatus,
        stage: diagnostics.stage, mediaStatus: terminalFailure ? 'failed' : 'loading' });
      sendToRenderer('online-play-diagnostics', {
        requestId: session.requestId,
        streamId: id,
        diagnostics: attemptPlaybackDiagnostics(session.requestId, entry.playbackDiagnostics),
        ...(faultCode ? { faultCode, stage: diagnostics.stage } : {}),
      });
    };
    try {
      return await withMediaRecovery(session.vid, entry.seriesId,
        { playInfo: entry.playInfo, quality: entry.quality, signal: controller.signal, requestId: session.requestId, recover: !session.mediaStarted,
          onBudgetExceeded: () => controller.abort(), onDiagnostics: publishPlaybackDiagnostics }, async (playInfo, recoverySignal) => {
        const identity = JSON.stringify([playInfo.url, playInfo.contentKey, playInfo.spadeA]);
        const checkIdentity = () => {
          if (session.mediaStarted && session.mediaIdentity !== identity) throw new Error('片源已变化，请重新连接播放');
        };
        checkIdentity();
        const hlsResponse = async () => {
          if (!entry.hlsJob) {
            entry.hlsIdentity = identity;
            // Range readers share this session's staging job. Cancelling one reader
            // must not abort another reader that is waiting for the same MP4.
            const hlsController = new AbortController();
            session.requests.add(hlsController);
            let hlsTimedOut = false;
            const hlsDeadline = setTimeout(() => { hlsTimedOut = true; hlsController.abort(); }, 90000);
            entry.hlsJob = trackOnlineWork(hlsController, (async () => {
              const prepared = {...entry}; delete prepared.hlsJob;
              await prepareHlsEntry(playInfo,prepared,hlsController.signal,received => sendToRenderer('online-play-progress',
                {vid:session.vid,seriesId:entry.seriesId,vidIndex:entry.vidIndex,requestId:session.requestId,received,total:0,percent:0,phase:'downloading'}));
              try {
                if (hlsController.signal.aborted || !onlineSessions.has(id)) throw Object.assign(new Error('已取消 HLS 准备'), { code: 'ERR_CANCELED' });
                checkIdentity();
              } catch (error) { disposeOnlineDisk(prepared); throw error; }
              Object.assign(entry,prepared,{mediaIdentity:identity,vid:session.vid,source:/^custom:[^:]+/.exec(session.vid)?.[0] || 'hongguo',complete:true});
              delete entry.playInfo;
              onlineCache.set(session.cacheKey || session.vid,entry); trimOnlineCache();
            })().catch(error => {
              delete entry.hlsJob; delete entry.hlsIdentity;
              if (hlsTimedOut) error.code = 'ETIMEDOUT';
              throw error;
            }).finally(() => {
              clearTimeout(hlsDeadline); session.requests.delete(hlsController);
            }));
          }
          if (entry.hlsIdentity !== identity) throw new Error('片源已变化，请重新连接播放');
          await awaitMediaOperation(entry.hlsJob, controller.signal); checkIdentity();
          session.mediaStarted = true; session.mediaIdentity = identity;
          cleanup(); return diskMediaResponse(request,entry,session);
        };
        if (playInfo.format === 'hls') return hlsResponse();
        // A fallback can change encryption and size; serve Range only after decoding that candidate.
        if (playInfo.spadeA || playInfo.contentKey) {
          const buffer = await trackOnlineWork(controller, fetchDecryptedEpisodeOnce(session.vid, null, entry.seriesId, playInfo, recoverySignal));
          checkIdentity();
          entry.buffer = buffer; entry.size = buffer.length; entry.mediaIdentity = identity; delete entry.playInfo;
          session.mediaStarted = true; session.mediaIdentity = identity;
          cleanup();
          return bufferedMediaResponse(request, buffer);
        }
        const upstream = await requestMedia(playInfo, { method: request.method, signal: controller.signal,
          headers: range ? { Range: range } : {}, validateStatus: status => [200, 206, 416].includes(status) });
        try { checkIdentity(); } catch (error) { upstream.data.destroy(); throw error; }
        if (playInfo.format === 'hls') { upstream.data.destroy(); return hlsResponse(); }
        entry.playInfo = playInfo;
        const mime = String(upstream.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
        const headers = { 'Content-Type': /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(mime)
          ? mime : playInfo.format === 'mp4' ? 'video/mp4' : 'application/octet-stream', 'Cache-Control': 'no-store' };
        for (const name of ['content-length', 'content-range', 'accept-ranges']) {
          if (upstream.headers[name]) headers[name] = upstream.headers[name];
        }
        if (request.method === 'HEAD' || upstream.status === 416) {
          if (request.method === 'HEAD' && upstream.status !== 416) { session.mediaStarted = true; session.mediaIdentity = identity; }
          upstream.data.destroy(); cleanup();
          return new Response(null, { status: upstream.status, headers });
        }
        const candidateSource = playInfo.source || entry.playbackSource || 'unknown';
        const wholeResponse = request.method === 'GET' && (
          upstream.status === 200 && !range
          || upstream.status === 206 && (() => {
            const match = /^bytes\s+0-(\d+)\/(\d+)$/i.exec(upstream.headers['content-range'] || '');
            return !!match && Number(match[1]) + 1 >= Number(match[2]);
          })()
        );
        let ended = false, transferSettled = false;
        const recordMediaRead = (mediaRead, status, code) => {
          if (transferSettled) return;
          transferSettled = status === 'media-failed' || mediaRead === 'complete';
          const diagnostic = updatePlaybackRoute(entry.playbackDiagnostics, candidateSource, {
            status,
            mediaRead,
            ...(code ? { code } : {}),
          }, {
            stage: 'media',
            source: candidateSource,
            mediaRead,
            ...(code ? { code } : {}),
          });
          publishPlaybackDiagnostics(diagnostic, status === 'media-failed');
        };
        upstream.data.once('end', () => {
          ended = true;
          if (!upstream.data.readableDidRead) {
            recordMediaRead('failed', 'media-failed', 'EMPTY_RESPONSE');
          } else {
            recordMediaRead(wholeResponse ? 'complete' : 'partial', 'ready');
          }
        });
        upstream.data.once('error', error => {
          if (controller.signal.aborted || ['ABORT_ERR', 'ERR_CANCELED'].includes(error?.code)) {
            // Chromium cancels the old body when seeking; Readable.toWeb reports
            // this as an abort before close, without aborting the Request signal.
            controller.abort();
            return;
          }
          const status = Number(error?.status || error?.response?.status);
          const code = safeCode(error?.code) || (status >= 300 && status <= 599 ? `HTTP_${status}` : 'MEDIA_TRANSFER_ERROR');
          recordMediaRead('failed', 'media-failed', code);
          hongguo.markWebMediaFailure?.(playInfo);
        });
        upstream.data.once('close', () => {
          cleanup();
          if (!ended && !controller.signal.aborted) {
            recordMediaRead('failed', 'media-failed', 'ERR_STREAM_PREMATURE_CLOSE');
          }
        });
        // Later requests must reconnect by playback time, never reuse offsets against a new rendition.
        session.mediaStarted = true;
        session.mediaIdentity = identity;
        const body = require('./src/native/media-response-body').mediaResponseBody(upstream.data, {
          signal: controller.signal, onCancel: () => controller.abort(), idleTimeoutMs: MEDIA_IDLE_TIMEOUT_MS,
        });
        return new Response(body, { status: upstream.status, headers });
      });
    } catch (error) {
      cleanup();
      const faultCode = classifyPlaybackError(error, { stage: error.stage || 'media', expiresAt: entry.playInfo?.expiresAt || 0 });
      if (!controller.signal.aborted) {
        hongguo.playbackDiagnostics?.record({ requestId: session.requestId, event: 'failure', faultCode,
          code: error.code, httpStatus: playbackHttpStatus(error), stage: error.stage || 'media' });
        sendToRenderer('online-play-diagnostics', { requestId: session.requestId, streamId: id, faultCode,
          stage: error.stage || 'media', diagnostics: attemptPlaybackDiagnostics(session.requestId, {
            ...(error.playbackDiagnostics || {}), stage: error.stage || 'media', code: error.code,
            faultCode, httpStatus: playbackHttpStatus(error),
          }) });
      }
      if (error.code === 'MEDIA_TOO_LARGE') sendToRenderer('online-play-progress', { requestId: session.requestId, code: error.code, error: error.message });
      return new Response('media unavailable', { status: controller.signal.aborted ? 499 : 502 });
    }
  }));
}

/** 发放进程内随机播放地址，不向网页暴露本地路径。 */
function localPlayUrl(filePath, options) {
  if (!filePath) return null;
  return mediaAccess.localUrl(filePath, options);
}

/**
 * 注册本地文件播放协议。
 * 改由主进程用 Node 读文件供给，而不是让 Chromium 读 file://：
 * 开发模式下渲染页面来自 http://localhost:5173，Chromium 会以
 * 「Not allowed to load local resource」拒绝 file:// 请求（表现为播放器黑屏、进度 0:00）。
 * 走自定义协议后开发/打包两种模式行为一致，并且支持 Range 拖动进度。
 */
function localMediaBody(file, options) {
  const stream = fs.createReadStream(file, options);
  localFileReaders.set(file, (localFileReaders.get(file) || 0) + 1);
  stream.once('close', () => {
    const remaining = localFileReaders.get(file) - 1;
    if (remaining) localFileReaders.set(file, remaining); else localFileReaders.delete(file);
  });
  return Readable.toWeb(stream);
}

function registerLocalProtocol() {
  protocol.handle(LOCAL_SCHEME, mediaWithCors(async (request) => {
    try {
      if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
      const filePath = mediaAccess.resolveLocal(request.url);
      if (!filePath) {
        return new Response('bad path', { status: 400, headers: { 'Content-Type': 'text/plain' } });
      }
      // 只允许取视频文件，避免该协议被用来读取任意本地文件
      if (!/\.(mp4|m4v|mov|webm)$/i.test(filePath)) {
        return new Response('forbidden', { status: 403, headers: { 'Content-Type': 'text/plain' } });
      }
      if (!isLocalMediaAuthorized(filePath)) {
        return new Response('forbidden', { status: 403, headers: { 'Content-Type': 'text/plain' } });
      }

      let size = 0;
      try {
        size = (await fsp.stat(filePath)).size;
      } catch (_) {
        console.warn('[Local] 文件不存在:', filePath);
        return new Response('not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
      }

      const range = mediaRange(request.headers.get('range'), size);
      if (range === false) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
      if (range) {
        const { start, end } = range;
        return new Response(request.method === 'HEAD' ? null : localMediaBody(filePath, { start, end }), {
          status: 206,
          headers: {
            'Content-Type': 'video/mp4',
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${start}-${end}/${size}`,
            'Content-Length': String(end - start + 1),
          },
        });
      }

      return new Response(request.method === 'HEAD' ? null : localMediaBody(filePath), {
        status: 200,
        headers: {
          'Content-Type': 'video/mp4',
          'Accept-Ranges': 'bytes',
          'Content-Length': String(size),
        },
      });
    } catch (e) {
      console.error('[Local] 读取失败:', e.message);
      return new Response('error', { status: 500, headers: { 'Content-Type': 'text/plain' } });
    }
  }));
}

/** App CENC uses native FFmpeg for both senc and saiz/saio layouts. Never log key/args. */
async function decryptContentKeyFile(input, output, contentKey, { signal, cancelToken } = {}) {
  if (typeof contentKey !== 'string' || !/^[a-f\d]{32}$/i.test(contentKey)) throw new Error('片源解密密钥格式无效');
  if (signal?.aborted) throw new Error('已取消媒体解密');
  cancelToken?.throwIfRequested();
  const executable = resolveFfmpeg('ffmpeg');
  if (!executable) throw new Error('未找到内置 FFmpeg，无法准备该片源。请重新下载完整发行包并运行；若已自行安装 FFmpeg，请完全退出软件后重启再试');
  try {
    await new Promise((resolve, reject) => {
      const { spawn } = require('child_process');
      const child = spawn(executable, ['-y', '-hide_banner', '-loglevel', 'error',
        '-decryption_key', contentKey, '-i', input, '-map', '0:v:0', '-map', '0:a?',
        '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', output],
      { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      let cancelled = false, killTimer;
      const abort = () => {
        if (cancelled) return;
        cancelled = true; child.kill('SIGTERM');
        killTimer = setTimeout(() => child.kill('SIGKILL'), 2000);
      };
      const cleanup = () => {
        clearTimeout(killTimer);
        signal?.removeEventListener('abort', abort);
        cancelToken?.unsubscribe(abort);
      };
      // Discard native diagnostics: they may contain private input paths or key material.
      child.stderr.on('data', () => {});
      signal?.addEventListener('abort', abort, { once: true });
      cancelToken?.subscribe(abort);
      if (signal?.aborted || cancelToken?.reason) abort();
      child.once('error', () => { cleanup(); reject(new Error('无法启动内置 FFmpeg')); });
      child.once('close', code => {
        cleanup();
        if (cancelled) reject(new Error('已取消媒体解密'));
        else if (code !== 0) reject(new Error(`媒体解密失败（FFmpeg 退出码 ${code}），请重新获取片源后重试`));
        else resolve();
      });
    });
    if (signal?.aborted) throw new Error('已取消媒体解密');
    cancelToken?.throwIfRequested();
    if ((await fsp.stat(output)).size === 0) throw new Error('媒体解密没有生成可用文件');
  } catch (error) {
    try { await fsp.unlink(output); } catch (_) {}
    if (!signal?.aborted && !cancelToken?.reason) {
      error.code ||= 'MEDIA_DECRYPT_FAILED';
      error.faultCode ||= 'MEDIA_DECRYPT_FAILED';
      error.stage = 'decrypt';
    }
    throw error;
  }
}

/**
 * CENC 解密：FFmpeg 仍是主路径，覆盖 senc / saiz-saio、16 字节 IV、cbcs 等变体。
 * 只有在 FFmpeg 不可用或解密失败，且片源落在纯 JS 链的已知能力内时，才用同一个
 * contentKey 走 decryptInWorker 兜底；兜底失败时保留 FFmpeg 的原始错误，
 * 避免把「内置 FFmpeg 缺失」或「编码不支持」替换成更模糊的结论。
 */
async function decryptContentKeyWithFallback(input, output, contentKey, { signal, cancelToken } = {}) {
  try {
    await decryptContentKeyFile(input, output, contentKey, { signal, cancelToken });
    return 'ffmpeg';
  } catch (error) {
    if (signal?.aborted || cancelToken?.reason) throw error;
    if (typeof hongguo.cencCompatibility !== 'function') throw error;
    let compatibility;
    try { compatibility = hongguo.cencCompatibility(await fsp.readFile(input)); }
    catch (_) { throw error; }
    if (!compatibility.ok) throw error;
    try {
      await decryptInWorker({ srcPath: input, dstPath: output, key: Buffer.from(contentKey, 'hex') }, { signal, cancelToken });
    } catch (fallbackError) {
      // 保留 FFmpeg 的原始诊断（缺失或编码不支持最贴近用户可行动的原因），并附上兜底失败原因。
      try { error.fallbackReason = String(fallbackError?.message || fallbackError).slice(0, 120); } catch (_) {}
      throw error;
    }
    if (signal?.aborted || cancelToken?.reason) throw new Error('已取消媒体解密');
    const size = await fsp.stat(output).then(stats => stats.size, () => 0);
    if (!size) throw error;
    return 'js';
  }
}

/** Encrypted sources and compatibility transcoding still require the complete MP4. */
async function fetchDecryptedEpisode(vid, onProgress, seriesId, playInfo, signal, maxBytes = ONLINE_MAX_BYTES, force = false, quality = 'auto', getRequestId) {
  return withMediaRecovery(vid, seriesId, { playInfo, signal, force, quality, getRequestId }, (candidate, recoverySignal) =>
    fetchDecryptedEpisodeOnce(vid, onProgress, seriesId, candidate, recoverySignal, maxBytes));
}

async function fetchDecryptedEpisodeOnce(vid, onProgress, seriesId, playInfo, signal, maxBytes = ONLINE_MAX_BYTES) {
  maxBytes = Math.min(maxBytes, ONLINE_MAX_BYTES);
  const tooLarge = () => Object.assign(new Error('本集过大，请下载后播放'), { code: 'MEDIA_TOO_LARGE' });
  if (!playInfo?.url) throw new Error(playInfo?.error || '未获取到有效播放地址');
  if (signal?.aborted) throw new Error('已取消播放');
  const receiveHls = async () => {
    const directory = await fsp.mkdtemp(path.join(app.getPath('temp'), 'hongguo-hls-buffer-'));
    const file = path.join(directory, 'video.mp4');
    try {
      await prepareHlsFile(playInfo, file, { signal, tempCapacityBytes: maxBytes, onProgress: received => onProgress?.(received, 0) });
      if (fs.statSync(file).size > maxBytes) throw tooLarge();
      if (signal?.aborted) throw Object.assign(new Error('已取消播放'), { code: 'ERR_CANCELED' });
      return await fsp.readFile(file);
    } finally { await fsp.rm(directory, { recursive: true, force: true }); }
  };
  if (playInfo.format === 'hls') return receiveHls();
  if (playInfo.contentKey && !/^[a-f\d]{32}$/i.test(playInfo.contentKey)) throw new Error('片源解密密钥格式无效');
  const response = await requestMedia(playInfo, { signal });
  if (playInfo.format === 'hls') { response.data.destroy(); return receiveHls(); }
  const stopIdle = guardMediaIdle(response.data);
  const total = Number(response.headers['content-length']) || 0;
  if (total > maxBytes) { stopIdle(); response.data.destroy(); throw tooLarge(); }
  const chunks = [];
  let received = 0, lastProgress = 0;
  if (playInfo.contentKey) {
    let temporary;
    try {
      temporary = await fsp.mkdtemp(path.join(app.getPath('temp'), 'hongguo-decrypt-'));
      const input = path.join(temporary, 'encrypted.mp4'), output = path.join(temporary, 'decoded.mp4');
      response.data.on('data', chunk => {
        received += chunk.length;
        if (received > maxBytes) { response.data.destroy(tooLarge()); return; }
        if (onProgress && (Date.now() - lastProgress >= 150 || received === total)) {
          onProgress(received, total); lastProgress = Date.now();
        }
      });
      await pipeline(response.data, fs.createWriteStream(input, { mode: 0o600 }), { signal });
      if (!received || (total && received !== total)) throw mediaTransferError('视频下载不完整，请重试');
      if (onProgress) onProgress(received, received, 'decrypting');
      await decryptContentKeyWithFallback(input, output, playInfo.contentKey, { signal });
      if ((await fsp.stat(output)).size > maxBytes) throw tooLarge();
      return await fsp.readFile(output);
    } finally {
      stopIdle();
      response.data.destroy();
      if (temporary) await fsp.rm(temporary, { recursive: true, force: true });
    }
  }
  try {
    for await (const chunk of response.data) {
      received += chunk.length;
      if (received > maxBytes) { response.data.destroy(); throw tooLarge(); }
      chunks.push(chunk);
      if (onProgress && (Date.now() - lastProgress >= 150 || received === total)) {
        onProgress(received, total); lastProgress = Date.now();
      }
    }
  } finally {
    stopIdle();
  }
  if (signal?.aborted) throw new Error('已取消播放');
  if (!received || (total && received !== total)) throw mediaTransferError('视频下载不完整，请重试');
  let buf = Buffer.concat(chunks);
  if (playInfo.spadeA) {
    if (onProgress) onProgress(buf.length, buf.length, 'decrypting');
    const key = hongguo.deriveKey(playInfo.spadeA);
    if (!key) throw Object.assign(new Error('密钥派生失败'), { code: 'MEDIA_DECRYPT_FAILED', stage: 'decrypt' });
    try { buf = await decryptInWorker({ buffer: buf, key }, { signal }); }
    catch (error) {
      if (!signal?.aborted) Object.assign(error, { faultCode: 'MEDIA_DECRYPT_FAILED', stage: 'decrypt' });
      throw error;
    }
  }
  return buf;
}

async function prepareHlsEntry(playInfo,entry,signal,onProgress) {
  entry.disk = {directory:await fsp.mkdtemp(path.join(app.getPath('temp'),'hongguo-online-')),readers:0};
  entry.filePath = path.join(entry.disk.directory,'video.mp4');
  try {
    await prepareHlsFile(playInfo,entry.filePath,{signal,onProgress});
    await verifyDownloadQuality(entry.filePath,entry.quality || 'auto');
    if (signal.aborted) throw new Error('已取消播放');
    entry.size = fs.statSync(entry.filePath).size;
  } catch (error) { disposeOnlineDisk(entry); throw error; }
}

ipcMain.handle('prepare-online-play', async (event, payload) => {
  const { vid, seriesId, vidIndex, requestId, prefetch = false, force = false, recoveryCount = 0 } = payload || {};
  if (!vid) return { success: false, error: '缺少 vid' };
  if (/^hema:/.test(String(vid)) || /^hema:/.test(String(seriesId || ''))) return { success: false, error: '河马来源已移除' };
  let quality;
  try { quality = playbackQuality(payload.quality, vid); } catch (error) { return { success: false, error: error.message }; }
  const sourceVid = String(vid);
  const allowLowerQuality = payload.allowLowerQuality === true && quality !== 'auto' && /^\d{1,30}$/.test(sourceVid);
  const key = onlineCacheKey(sourceVid, quality, allowLowerQuality), streamId = randomUUID();
  const session = { vid: sourceVid, seriesId: String(seriesId || ''), vidIndex: Number(vidIndex), cacheKey: key, requestId, requests: new Set(), entry: null };
  onlineSessions.set(streamId, session);
  playbackStateReporter.begin({ streamId, requestId, prefetch, recoveryCount });
  try {
    checkCustomAccess(sourceVid);
    const checkedPlayInfo = /^(xifan|custom):/.test(sourceVid) ? await hongguo.fetchPlayUrlSingle(sourceVid, seriesId, { force, quality, requestId }) : null;
    if (!onlineSessions.has(streamId)) throw new Error('已取消播放');
    if (checkedPlayInfo && !checkedPlayInfo.url) throw new Error(checkedPlayInfo.error || '来源未开放该集');
    if (force) deleteOnlineCacheEntry(key);
    let entry = onlineCache.get(key), cached = !!entry;
    if (!entry) {
      let job = onlinePreparing.get(key);
      if (!job || (force && !job.force)) {
        const controller = new AbortController();
        job = { controller, force };
        session.job = job;
        onlinePreparing.set(key, job);
        job.promise = trackOnlineWork(controller, (async () => {
          const progress = (received,total,phase) => {
            for (const active of onlineSessions.values()) if (active.cacheKey === key) {
              sendToRenderer('online-play-progress',{vid:sourceVid,seriesId,vidIndex,requestId:active.requestId,
                received,total,percent:total?Math.floor(received/total*100):0,phase:phase||'downloading'});
            }
          };
          const prepared = await withMediaRecovery(sourceVid,seriesId,{playInfo:checkedPlayInfo,quality,allowLowerQuality,force,signal:controller.signal,
            getRequestId: () => foregroundPlaybackRequestId(active => active.job === job)},async (playInfo, recoverySignal) => {
            const entry = {quality:allowLowerQuality?'auto':quality,codec:playInfo.codec || '',size:0,lastUsed:Date.now(),seriesId:String(seriesId||''),vidIndex:Number(vidIndex)||0};
            if (playInfo.format === 'hls') await prepareHlsEntry(playInfo,entry,recoverySignal,received => progress(received,0));
            else if (!prefetch && !playInfo.spadeA && !playInfo.contentKey) return {...entry,playInfo};
            else {
              entry.buffer = await fetchDecryptedEpisodeOnce(sourceVid,progress,seriesId,playInfo,recoverySignal);
              entry.size = entry.buffer.length;
            }
            if (controller.signal.aborted) throw new Error('已取消播放');
            Object.assign(entry,{vid:sourceVid,source:/^custom:[^:]+/.exec(sourceVid)?.[0] || /^(xifan):/.exec(sourceVid)?.[1] || 'hongguo',complete:true});
            return entry;
          });
          prepared.lastUsed = Date.now();
          // Every waiter owns the finished file before eviction can remove its cache entry.
          for (const active of onlineSessions.values()) if (active.job === job) active.entry = {...prepared};
          if (prepared.complete && onlinePreparing.get(key) === job) { onlineCache.set(key,prepared); trimOnlineCache(); }
          return prepared;
        })().finally(() => { if (onlinePreparing.get(key) === job) onlinePreparing.delete(key); }));
      }
      session.job = job;
      entry = await job.promise;
    }
    if (!onlineSessions.has(streamId)) throw new Error('已取消播放');
    session.entry = { ...entry }; entry.lastUsed = Date.now();
    const source = entry.playbackSource || entry.playInfo?.source || 'unknown';
    return { success: true, url: `${STREAM_SCHEME}://play/${streamId}`, streamId, size: entry.size,
      cached, streaming: !!entry.playInfo, codec: entry.codec || '', source,
      diagnostics: attemptPlaybackDiagnostics(requestId, {
        ...(entry.playbackDiagnostics || {}),
        source: entry.playbackDiagnostics?.source || source,
        stage: entry.playbackDiagnostics?.stage || (entry.complete ? 'media' : 'source'),
        mediaRead: entry.playbackDiagnostics?.mediaRead || (entry.complete ? 'complete' : 'not-requested'),
      }) };
  } catch (error) {
    const cancelled = !onlineSessions.has(streamId) || error?.name === 'AbortError'
      || ['ABORT_ERR', 'ERR_CANCELED'].includes(error?.code);
    const stage = error?.stage || error?.playbackDiagnostics?.stage || (error?.code === 'MEDIA_DECODE_ERROR' ? 'decode' : 'source');
    releaseOnlineSession(streamId);
    if (cancelled) {
      hongguo.playbackDiagnostics?.record({ requestId, event: 'cancelled', stage });
      return { success: false, cancelled: true, error: '已取消播放', code: 'ERR_CANCELED', stage,
        diagnostics: sanitizePlaybackDiagnostics({ stage }) };
    }
    const code = safeCode(error?.code);
    const faultCode = classifyPlaybackError(error, { stage });
    const httpStatus = playbackHttpStatus(error);
    hongguo.playbackDiagnostics?.record({ requestId, event: 'failure', code, faultCode, httpStatus, stage });
    const diagnostics = attemptPlaybackDiagnostics(requestId, {
      ...(error?.playbackDiagnostics || {}), sourceTrace: error?.routeTrace, stage, code, faultCode, httpStatus,
    });
    return { success: false, error: playbackFailureMessage({ ...(error || {}), faultCode }), ...(code ? { code } : {}),
      ...(faultCode ? { faultCode } : {}), ...(httpStatus ? { httpStatus } : {}), stage, diagnostics };
  }
});

ipcMain.handle('release-online-play', async (event, payload = {}) => {
  for (const [id, session] of [...onlineSessions]) {
    if ((payload.streamId && id === payload.streamId) || (payload.requestId && session.requestId === payload.requestId)) releaseOnlineSession(id);
  }
  return { success: true };
});

ipcMain.handle('online-cache-status', async () => {
  const items = [...onlineCache.entries()].map(([vid, e]) => ({
    vid, size: e.size, vidIndex: e.vidIndex, seriesId: e.seriesId,
  }));
  return { success: true, count: items.length, bytes: onlineCacheTotal(), items };
});

async function clearSeriesPlaybackCache(sid) {
  const belongs = entry => String(entry?.seriesId || '') === sid;
  const jobs = new Set([...onlineSessions.values()].filter(belongs).map(session => session.job).filter(Boolean));
  for (const [id, session] of [...onlineSessions]) if (belongs(session)) releaseOnlineSession(id);
  await Promise.allSettled([...jobs].filter(job => ![...onlineSessions.values()].some(session => session.job === job)).map(job => job.promise));
  for (const [key, entry] of [...onlineCache]) if (belongs(entry)) deleteOnlineCacheEntry(key);

  const cacheDir = path.resolve(getCompatDir());
  const base = sanitizeFolderName(sid);
  let sidHash = 1469598103934665603n;
  for (let i = 0; i < sid.length; i++) {
    sidHash ^= BigInt(sid.charCodeAt(i));
    sidHash = (sidHash * 1099511628211n) & 0xffffffffffffffffn;
  }
  const hashedBase = base ? `${base}-${sidHash.toString(16).padStart(16, '0').slice(0, 10)}` : '';
  const legacyAmbiguous = !base || seriesRegistry.some(item => String(item.series_id) !== sid && sanitizeFolderName(String(item.series_id)) === base);
  const prefixes = [];
  if (/^\d+$/.test(sid) || !legacyAmbiguous) prefixes.push(base);
  if (!/^\d+$/.test(sid) && hashedBase) prefixes.push(hashedBase);
  const escapedPrefixes = prefixes.map(prefix => prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const namePattern = new RegExp(`^(?:${escapedPrefixes.join('|')})_(\\d{3,})(?:_(?:720p|1080p))?\\.mp4(?:\\.part)?$`);
  const ownsName = name => {
    const match = namePattern.exec(name);
    const index = match ? Number(match[1]) : 0;
    return !!match && Number.isSafeInteger(index) && index > 0 && match[1] === String(index).padStart(3, '0');
  };
  const outputForName = name => path.join(cacheDir, name.replace(/\.part$/, ''));

  const active = [...compatPreparing].filter(([output]) =>
    path.dirname(path.resolve(output)) === cacheDir && ownsName(path.basename(output)));
  for (const [output, job] of active) {
    job.cancelled = true;
    job.controller.abort();
    await job.promise;
  }

  let entries;
  try { entries = await fsp.readdir(cacheDir, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const entry of entries) {
    if (!entry.isFile() || !ownsName(entry.name)) continue;
    const file = path.join(cacheDir, entry.name);
    const output = outputForName(entry.name);
    const job = compatPreparing.get(output);
    if (job) {
      job.cancelled = true;
      job.controller.abort();
      await job.promise;
      continue;
    }
    if (isFileInUse(file)) continue;
    try { await fsp.unlink(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
ipcMain.handle('clear-series-playback-cache', async (_event, seriesId) => {
  try { await clearSeriesPlaybackCache(String(seriesId)); return { success: true }; }
  catch { return { success: false, error: '部分播放缓存未能清理，请停止播放后重试' }; }
});

ipcMain.handle('discover-cast-devices', async () => {
  try { return { success: true, devices: await casting.discover() }; }
  catch { return { success: false, error: '搜索电视失败，请检查局域网连接和防火墙' }; }
});
ipcMain.handle('start-casting', async (_event, payload = {}) => {
  if (castBusy) return { success: false, error: '正在连接电视，请稍候', ...casting.status() };
  castBusy = true;
  let pinned, pinnedFile, released = false;
  const release = () => {
    if (released) return;
    released = true;
    if (pinnedFile) {
      const remaining = (castFileRefs.get(pinnedFile) || 1) - 1;
      if (remaining) castFileRefs.set(pinnedFile, remaining); else castFileRefs.delete(pinnedFile);
    }
    if (pinned?.disk) { pinned.disk.readers--; disposeOnlineDisk(pinned); }
  };
  try {
    const source = String(payload.source || '');
    const file = mediaAccess.resolveLocal(source);
    let media;
    if (file) media = { filePath: file };
    else {
      const url = new URL(source);
      const entry = url.protocol === `${STREAM_SCHEME}:` && url.hostname === 'play' && onlineSessions.get(url.pathname.slice(1))?.entry;
      if (!entry?.complete) throw new Error('请先完整缓存本集');
      pinned = entry;
      if (entry.disk) entry.disk.readers++;
      media = { buffer: entry.buffer, filePath: entry.filePath };
    }
    pinnedFile = media.filePath;
    if (pinnedFile) castFileRefs.set(pinnedFile, (castFileRefs.get(pinnedFile) || 0) + 1);
    const result = await casting.start(String(payload.deviceId), { ...media, title: String(payload.title || '').slice(0,150), release });
    return { success: true, ...result, ...casting.status() };
  } catch (error) {
    release();
    return { success: false, error: '连接电视失败，请确认电视可用并重试', ...casting.status() };
  } finally { castBusy = false; }
});
ipcMain.handle('control-casting', async (_event, action) => {
  if (castBusy && action !== 'Stop') return { success: false, error: '正在连接电视，请稍候', ...casting.status() };
  try { await casting.control(action); return { success: true, ...casting.status() }; }
  catch { return { success: false, error: '电视控制失败，请重新连接', ...casting.status() }; }
});

ipcMain.handle('clear-online-cache', async () => {
  clearOnlineCache();
  return { success: true };
});

// ===== 兼容模式：把 HEVC 转成 H.264，解决「黑屏有声」=====
const COMPAT_MAX_BYTES = 4 * 1024 * 1024 * 1024; // 转码缓存上限
let compatDir = null;
let compatEncoder = null; // 探测到的最优 H.264 编码器

function getCompatDir() {
  if (!compatDir) {
    compatDir = path.join(app.getPath('userData'), 'compat-cache');
    try { fs.mkdirSync(compatDir, { recursive: true }); } catch (_) {}
    // No jobs have used this directory yet; remove leftovers from an interrupted run.
    try {
      for (const name of fs.readdirSync(compatDir)) {
        if ((name.startsWith('.tmp_') && name.endsWith('.mp4')) || name.endsWith('.mp4.part')) {
          try { fs.unlinkSync(path.join(compatDir, name)); } catch (_) {}
        }
      }
    } catch (_) {}
  }
  return compatDir;
}

function compatFileName(seriesId, vidIndex, quality = 'auto') {
  if (!['string', 'number'].includes(typeof vidIndex) || !/^[1-9]\d*$/.test(String(vidIndex))
    || !Number.isSafeInteger(Number(vidIndex))) throw new Error('集数必须是有效正整数');
  const rawId = String(seriesId);
  const safeId = sanitizeFolderName(rawId) || 'series';
  // Numeric 红果 IDs already have a collision-free representation. Other
  // source IDs contain punctuation that sanitizeFolderName removes, so add a
  // stable digest to prevent e.g. "xifan:a/b" and "xifan:ab" sharing a file.
  let hash = 1469598103934665603n;
  for (let i = 0; i < rawId.length; i++) {
    hash ^= BigInt(rawId.charCodeAt(i));
    hash = (hash * 1099511628211n) & 0xffffffffffffffffn;
  }
  const prefix = /^\d+$/.test(rawId)
    ? safeId
    : `${safeId}-${hash.toString(16).padStart(16, '0').slice(0, 10)}`;
  return `${prefix}_${String(Number(vidIndex)).padStart(3, '0')}${quality === 'auto' ? '' : `_${playbackQuality(quality)}`}.mp4`;
}

function legacyCompatFileName(seriesId, vidIndex, quality = 'auto') {
  const safeId = sanitizeFolderName(String(seriesId)) || 'series';
  return `${safeId}_${String(Number(vidIndex)).padStart(3, '0')}${quality === 'auto' ? '' : `_${playbackQuality(quality)}`}.mp4`;
}

function compatPathFor(seriesId, vidIndex, quality = 'auto') {
  const dir = getCompatDir();
  const current = path.join(dir, compatFileName(seriesId, vidIndex, quality));
  const legacy = path.join(dir, legacyCompatFileName(seriesId, vidIndex, quality));
  const rawId = String(seriesId);
  // Reuse an old cache only while its sanitized prefix is unambiguous. New
  // files always use the hashed name above, so future collisions cannot occur.
  if (legacy !== current && fs.existsSync(legacy)
    && !seriesRegistry.some(item => String(item.series_id) !== rawId
      && sanitizeFolderName(String(item.series_id)) === sanitizeFolderName(rawId))) return legacy;
  return current;
}

function compatCacheStatus() {
  const dir = getCompatDir();
  let files = 0;
  let bytes = 0;
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.mp4') || f.startsWith('.tmp_')) continue;
      try { bytes += fs.statSync(path.join(dir, f)).size; files++; } catch (_) {}
    }
  } catch (_) {}
  return { dir, files, bytes };
}

function trimCompatCache(currentOutput) {
  const dir = getCompatDir();
  const protectedFiles = new Set([currentOutput]);
  for (const [output, job] of compatPreparing) {
    protectedFiles.add(output);
    for (const file of job.files || []) protectedFiles.add(file);
  }
  let entries = [];
  try {
    entries = fs.readdirSync(dir)
      .filter((f) => f.endsWith('.mp4') && !f.startsWith('.tmp_'))
      .map((f) => {
        const p = path.join(dir, f);
        const st = fs.statSync(p);
        return { p, size: st.size, at: st.atimeMs || st.mtimeMs };
      });
  } catch (_) { return; }
  let total = entries.reduce((s, e) => s + e.size, 0);
  if (total <= COMPAT_MAX_BYTES) return;
  entries.sort((a, b) => a.at - b.at); // 最早访问的先删
  for (const e of entries) {
    if (total <= COMPAT_MAX_BYTES) break;
    if (protectedFiles.has(e.p)) continue;
    // 淘汰同样必须避开正在播放/投屏的文件，否则用户会看到「播到一半黑屏」。
    if (isFileInUse(e.p)) continue;
    try { fs.unlinkSync(e.p); total -= e.size; } catch (_) {}
  }
}

/** 探测可用的 H.264 编码器：先看列表，再实际试编一帧（列表里有不代表能用，如无 N 卡时的 nvenc） */
async function pickH264Encoder(ffmpegPath, task) {
  if (compatEncoder) return compatEncoder;
  const { execFile } = require('child_process');

  const list = await new Promise((resolve) => {
    const child = execFile(ffmpegPath, ['-hide_banner', '-encoders'], { timeout: 20000 }, (err, stdout) => {
      if (task?.child === child) delete task.child;
      resolve(String(stdout || ''));
    });
    if (task) task.child = child;
  });
  if (task?.cancelled) throw new Error('已取消');

  const available = (process.platform === 'darwin'
    ? ['h264_videotoolbox', 'libx264']
    : ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_mf', 'libx264']).filter((e) =>
    list.includes(e)
  );
  const candidates = gpuSafety.h264EncoderCandidates({
    platform: process.platform, available, safeMode: gpuLaunch.safeMode,
  });

  const works = (enc) =>
    new Promise((resolve) => {
      const child = execFile(
        ffmpegPath,
        ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=0.1',
         '-frames:v', '1', '-c:v', enc, '-f', 'null', '-'],
        { timeout: 25000 },
        (err) => { if (task?.child === child) delete task.child; resolve(!err); }
      );
      if (task) task.child = child;
    });

  for (const enc of candidates) {
    if (task?.cancelled) throw new Error('已取消');
    if (await works(enc)) {
      compatEncoder = enc;
      break;
    }
    console.log('[Compat] 编码器不可用，跳过:', enc);
  }
  if (!compatEncoder) compatEncoder = 'libx264';
  console.log('[Compat] 使用编码器:', compatEncoder);
  return compatEncoder;
}

/**
 * 转码为 H.264/AAC。
 * 返回 { success, path, size, elapsed }
 */
const compatPreparing = new Map();
const compatRequests = new Map();
let compatClearing = null;
const compatCancelled = () => ({ success: false, cancelled: true, error: '已取消转码' });
function cancelCompatJob(job) {
  job.cancelled = true;
  job.controller.abort();
}
ipcMain.handle('cancel-transcode-for-playback', async (_event, payload = {}) => {
  if (!payload.seriesId || payload.vidIndex == null) return { success: false };
  let key;
  try { key = compatPathFor(payload.seriesId, payload.vidIndex, playbackQuality(payload.quality, payload.vid || payload.seriesId)); }
  catch (error) { return { success: false, error: error.message }; }
  const request = payload.requestId ? compatRequests.get(String(payload.requestId)) : null;
  // An old request must never fall back to cancelling the newest job for this episode.
  if (payload.requestId && (!request || request.key !== key)) return { success: true };
  const job = request ? request.job : compatPreparing.get(key);
  if (request) request.cancelled = true;
  if (job && (!request || [...job.requests.values()].every(item => item.cancelled))) {
    cancelCompatJob(job);
    await job.promise;
  }
  return { success: true };
});
function compatibilityFailureMessage(error = {}) {
  if (error?.code === 'ERR_CANCELED') return '兼容转换已取消。';
  if (error?.code === 'MEDIA_TOO_LARGE') return '当前视频超出在线播放限制，请改用下载后播放。';
  if (error?.code === 'LOCAL_MEDIA_TOOL_ERROR') return '本机视频组件不可用，请修复安装后重试。';
  return '本机未能生成兼容视频，请重新连接片源或稍后重试。';
}
ipcMain.handle('transcode-for-playback', async (event, payload = {}) => {
  if (!payload.seriesId || payload.vidIndex == null) return { success: false, error: '缺少剧集信息' };
  if (/^hema:/.test(String(payload.seriesId)) || /^hema:/.test(String(payload.vid || ''))) return { success: false, error: '河马来源已移除' };
  let key;
  try { key = compatPathFor(payload.seriesId, payload.vidIndex, playbackQuality(payload.quality, payload.vid || payload.seriesId)); }
  catch (error) { return { success: false, error: error.message }; }
  const requestId = String(payload.requestId || randomUUID());
  const existing = compatRequests.get(requestId);
  if (existing) return existing.key === key ? existing.promise : { success: false, error: '请求标识已用于其他剧集' };
  // Register before every await, including permission lookup and a cancelled predecessor.
  const previous = compatPreparing.get(key);
  let job = previous;
  if (job && !job.cancelled && job.sourceVid !== String(payload.vid || '')) return { success: false, error: '该集已有不同来源的准备请求，请稍后重试' };
  if (!job || job.cancelled) {
    job = { controller: new AbortController(), cancelled: false, requests: new Map(), files: new Set(), sourceVid: String(payload.vid || '') };
    const clearing = compatClearing;
    job.promise = Promise.resolve().then(async () => {
      if (previous) await previous.promise;
      if (clearing) await clearing;
      if (job.cancelled) return compatCancelled();
      return transcodeForPlayback(payload, job);
    }).catch(error => ({ success: false, error: compatibilityFailureMessage(error), code: safeCode(error?.code) || 'TRANSCODE_FAILED' })).finally(() => {
      if (compatPreparing.get(key) === job) compatPreparing.delete(key);
    });
    compatPreparing.set(key, job);
  }
  const playbackRequestId = foregroundPlaybackRequestId(session => session.vid === String(payload.vid || '')
    && session.seriesId === String(payload.seriesId || '') && session.vidIndex === Number(payload.vidIndex));
  const request = { key, job, requestId, playbackRequestId, cancelled: false };
  job.requests.set(requestId, request);
  compatRequests.set(requestId, request);
  request.promise = job.promise.then(result => ({ ...(request.cancelled ? compatCancelled() : result), requestId })).finally(() => {
    job.requests.delete(requestId);
    if (compatRequests.get(requestId) === request) compatRequests.delete(requestId);
  });
  return request.promise;
});

async function transcodeForPlayback(payload, job = { controller: new AbortController() }) {
  let tmpInput, tmpOut, diskInput;
  const signal = job.controller.signal;
  const getRequestId = () => {
    for (const request of job.requests?.values() || []) {
      if (!request.cancelled && hongguo.playbackDiagnostics?.isForeground?.(request.playbackRequestId)) return request.playbackRequestId;
    }
    return '';
  };
  const checkCancelled = () => { if (signal.aborted) throw new Error('已取消转码'); };
  const abortPreparation = () => {
    const child = job.child;
    if (!child) return;
    try { child.kill('SIGTERM'); } catch (_) {}
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, 2000);
    timer.unref?.();
    child.once('close', () => clearTimeout(timer));
  };
  const reportProgress = data => {
    if (!job.requests) return sendToRenderer('transcode-progress', { ...data, requestId: payload.requestId });
    for (const request of job.requests.values()) {
      if (!request.cancelled) sendToRenderer('transcode-progress', { ...data, requestId: request.requestId });
    }
  };
  signal.addEventListener('abort', abortPreparation, { once: true });
  try {
    checkCancelled();
    const { seriesId, vidIndex, filePath, force } = payload || {};
    const quality = playbackQuality(payload.quality, payload.vid || seriesId);
    if (!seriesId || vidIndex == null) return { success: false, error: '缺少剧集信息' };
    const out = compatPathFor(seriesId, vidIndex, quality);
    job.files ||= new Set();
    if (filePath) job.files.add(filePath);
    if (filePath && fs.existsSync(filePath) && !isInsideMediaRoot(filePath) && !isRecordedMediaFile(filePath, payload)) {
      return { success: false, error: '只能转码下载目录中的视频' };
    }
    if (!(filePath && fs.existsSync(filePath)) && (/^(xifan|custom):/.test(String(seriesId)) || /^(xifan|custom):/.test(String(payload.vid)))) {
      const current = await hongguo.fetchEpisodeList(seriesId);
      checkCancelled();
      const episode = current.episodes.find(ep => Number(ep.vid_index) === Number(vidIndex));
      if (!episode || (payload.vid && payload.vid !== episode.vid)) return { success: false, error: '分集来源不匹配' };
      if (episode.locked) return { success: false, error: '该集已锁定，请在来源平台解锁' };
    }

    if (!force && fs.existsSync(out) && fs.statSync(out).size > 1024 * 100) {
      // 命中缓存
      try { fs.utimesSync(out, new Date(), new Date()); } catch (_) {}
      return { success: true, url: localPlayUrl(out), size: fs.statSync(out).size, cached: true };
    }

    const ffmpegPath = resolveFfmpeg('ffmpeg');
    const ffprobePath = resolveFfmpeg('ffprobe');
    if (!ffmpegPath) return { success: false, error: '本机视频组件不可用，请修复安装后重试。', code: 'LOCAL_MEDIA_TOOL_ERROR' };

    // 1) 优先本地原件；强制重建时跳过在线缓存，重新获取输入。
    let inputPath = filePath || null;
    if (!inputPath || !fs.existsSync(inputPath)) {
      const vid = payload.vid;
      if (!vid) return { success: false, error: '既没有本地文件，也没有 vid' };
      const cached = !force && onlineCache.get(onlineCacheKey(vid, quality));
      if (cached?.filePath) { diskInput = cached; cached.disk.readers++; inputPath = cached.filePath; }
      else {
        const playInfo = String(vid).startsWith('custom:') ? await hongguo.fetchPlayUrlSingle(String(vid),seriesId,{force:!!force,quality,getRequestId}) : null;
        tmpInput = path.join(getCompatDir(), `.tmp_${randomUUID()}.mp4`);
        if (playInfo) await withMediaRecovery(vid,seriesId,{playInfo,signal,quality,getRequestId},async (candidate,recoverySignal) => {
          if (candidate.format === 'hls') await prepareHlsFile(candidate,tmpInput,{signal:recoverySignal});
          else {
            const buf = await fetchDecryptedEpisodeOnce(String(vid),()=>{},seriesId,candidate,recoverySignal);
            checkCancelled(); fs.writeFileSync(tmpInput,buf);
          }
        });
        else {
          const buf = cached?.buffer || await fetchDecryptedEpisode(String(vid), () => {}, seriesId, playInfo, signal, ONLINE_MAX_BYTES, !!force, quality, getRequestId);
          checkCancelled(); fs.writeFileSync(tmpInput,buf);
        }
        inputPath = tmpInput;
      }
    }

    if (quality !== 'auto') await verifyDownloadQuality(inputPath, quality);
    const duration = ffprobePath ? await probeDuration(ffprobePath, inputPath, job) : 0;
    checkCancelled();
    let encoder = force ? 'libx264' : await pickH264Encoder(ffmpegPath, job);
    checkCancelled();

    const started = Date.now();
    for (let attempt = 0; attempt < 2; attempt++) {
      checkCancelled();
      // 2) 转码（硬件编码器用各自推荐的参数）
      const encArgs = encoder === 'libx264'
        ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-profile:v', 'high', '-level', '4.2']
        : encoder === 'h264_videotoolbox'
        ? ['-c:v', 'h264_videotoolbox', '-b:v', '6M', '-pix_fmt', 'yuv420p']
        : encoder === 'h264_nvenc'
        ? ['-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', '23', '-b:v', '0']
        : encoder === 'h264_qsv'
        ? ['-c:v', 'h264_qsv', '-global_quality', '23']
        : encoder === 'h264_amf'
        ? ['-c:v', 'h264_amf', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '23', '-qp_p', '23']
        : ['-c:v', encoder, '-cq', '23'];

      tmpOut = out + '.part';
      try { fs.existsSync(tmpOut) && fs.unlinkSync(tmpOut); } catch (_) {}

      const { spawn } = require('child_process');
      const args = [
        '-y', '-hide_banner', '-i', inputPath,
        ...encArgs,
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k',
        '-movflags', '+faststart',
        '-progress', 'pipe:1', '-nostats',
        '-f', 'mp4', tmpOut,
      ];

      console.log(`[Compat] 转码 第${vidIndex}集  编码器=${encoder}  时长=${duration.toFixed(0)}s`);
      let stderrTail = '';
      const code = await new Promise((resolve) => {
        const child = spawn(ffmpegPath, args, { windowsHide: true });
        let killTimer;
        const abort = () => {
          try { child.kill('SIGTERM'); } catch (_) {}
          killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, 2000);
          killTimer.unref?.();
        };
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        let buf = '';
        child.stdout.on('data', (d) => {
          buf += d.toString();
          const lines = buf.split('\n');
          buf = lines.pop() || '';
          for (const line of lines) {
            const m = line.match(/^out_time_us=(\d+)/);
            if (m && duration > 0) {
              const sec = parseInt(m[1], 10) / 1e6;
              const pct = Math.max(0, Math.min(99, Math.floor((sec / duration) * 100)));
              reportProgress({ seriesId: String(seriesId), vidIndex: Number(vidIndex), percent: pct });
            }
          }
        });
        child.stderr.on('data', (d) => { stderrTail = (stderrTail + d.toString()).slice(-1500); });
        child.on('error', (e) => { stderrTail += ' | spawn: ' + e.message; resolve(-1); });
        child.on('close', (c) => {
          signal.removeEventListener('abort', abort);
          clearTimeout(killTimer);
          resolve(c);
        });
      });
      checkCancelled();

      if (code !== 0 || !fs.existsSync(tmpOut)) {
        try { fs.existsSync(tmpOut) && fs.unlinkSync(tmpOut); } catch (_) {}
        const tail = stderrTail.split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300);
        console.warn('[Compat] 转码失败 code=', code, tail);
        if (encoder !== 'libx264') {
          encoder = 'libx264';
          continue;
        }
        return { success: false, error: compatibilityFailureMessage({ code: 'TRANSCODE_FAILED' }), code: 'TRANSCODE_FAILED' };
      }
      break;
    }

    fs.renameSync(tmpOut, out);
    trimCompatCache(out);
    const size = fs.statSync(out).size;
    const elapsed = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`[Compat] 完成 ${(size / 1048576).toFixed(1)}MB  用时 ${elapsed}s`);

    reportProgress({ seriesId: String(seriesId), vidIndex: Number(vidIndex), percent: 100, done: true });
    return { success: true, url: localPlayUrl(out), size, elapsed: Number(elapsed), encoder };
  } catch (error) {
    if (signal.aborted) return compatCancelled();
    console.error('[Compat] 转码失败:', error.message);
    const code = safeCode(error?.code) || 'TRANSCODE_FAILED';
    return { success: false, error: compatibilityFailureMessage({ code }), code };
  } finally {
    signal.removeEventListener('abort', abortPreparation);
    if (diskInput) { diskInput.disk.readers--; disposeOnlineDisk(diskInput); }
    for (const temporary of [tmpInput, tmpOut]) {
      if (temporary) { try { await fsp.unlink(temporary); } catch (_) {} }
    }
  }
}

ipcMain.handle('compat-cache-status', async () => {
  const st = compatCacheStatus();
  return { success: true, ...st, maxBytes: COMPAT_MAX_BYTES };
});

ipcMain.handle('clear-compat-cache', async () => {
  if (compatClearing) return compatClearing;
  const jobs = [...compatPreparing.values()];
  for (const job of jobs) cancelCompatJob(job);
  const clearing = Promise.all(jobs.map(job => job.promise)).then(() => {
    const dir = getCompatDir();
    let freed = 0, count = 0, failed = 0;
    try {
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.mp4') && !f.endsWith('.part')) continue;
        const p = path.join(dir, f);
        // 正在播放/投屏的文件不能被删除：投屏按 Range 逐段请求，删掉后下一段直接 404。
        if (!f.endsWith('.part') && isFileInUse(p)) continue;
        try { const size = fs.statSync(p).size; fs.unlinkSync(p); freed += size; count++; } catch (_) { failed++; }
      }
    } catch (_) { failed++; }
    return { success: failed === 0, count, freed, error: failed ? '部分兼容缓存删除失败，请稍后重试' : undefined };
  }).finally(() => { if (compatClearing === clearing) compatClearing = null; });
  compatClearing = clearing;
  return clearing;
});

/** 报告本机是否能解码 HEVC（供界面提前提示） */
ipcMain.handle('decode-capability', async () => ({
  ffmpegEncoder: compatEncoder || null,
  compatDir: getCompatDir(),
}));



/**
 * 把若干集加入下载队列（批量下载与播放器「下载本集」共用）。
 * 返回新建的任务数。
 */
async function enqueueEpisodes({ seriesId, seriesTitle, episodes, cover, quality, nasDestination }) {
  if (!Array.isArray(episodes) || episodes.length === 0) return 0;
  if (/^hema:/.test(String(seriesId)) || episodes.some(ep => /^hema:/.test(String(ep.vid)))) throw new Error('河马来源已移除，旧任务保留但无法继续下载');
  const settings = getCurrentSettings();
  const downloadQuality = normalizeDownloadQuality(quality ?? settings.download_quality);
  if (/^(xifan|custom):/.test(String(seriesId))) {
    const current = await hongguo.fetchEpisodeList(seriesId);
    episodes = episodes.map(requested => {
      const ep = current.episodes.find(item => item.vid === requested.vid && Number(item.vid_index) === Number(requested.vid_index));
      if (!ep) throw new Error('分集不属于所选来源，请重新打开剧集');
      if (ep.locked) throw new Error('该集已锁定，请在来源平台解锁');
      return ep;
    });
  } else if (episodes.some(ep => /^(xifan|custom):/.test(String(ep.vid)))) {
    throw new Error('剧集来源不匹配');
  }

  // Validate duplicate quality before changing the queue or files. Never replace a user's file.
  const nasReady = new Set();
  for (const ep of episodes) {
    const dup = downloadTasks.find(t => String(t.hongguoInfo?.vid) === String(ep.vid));
    if (dup && ['pending', 'downloading'].includes(dup.status) && normalizeDownloadQuality(dup.downloadQuality) !== downloadQuality) {
      throw new Error('同一集已有其他清晰度的下载任务，请先停止该任务再重新选择');
    }
    if (dup?.status === 'completed' && hasCompleteTaskFile(dup)) {
      dup.actualQuality = await verifyDownloadQuality(dup.savePath, downloadQuality, true);
    }
    if (nasDestination) {
      const finalPath = path.join(nasDestination.directory, nasEpisodeFilename(nasDestination, ep));
      if (dup && (dup.status === 'downloading' || runningDownloads.has(dup.id)) && dup.savePath !== finalPath)
        throw new Error('该剧正在下载到其他位置，请先暂停下载，再选择新的保存文件夹');
      if (downloadTasks.some(task => task !== dup && task.savePath === finalPath && String(task.hongguoInfo?.vid) !== String(ep.vid)))
        throw new Error('所选目录的视频路径与其他分集冲突，未覆盖已有文件');
      const target = await inspectNasEpisode(nasDestination, ep);
      if (target.status === 'existing') {
        await verifyDownloadQuality(target.path, downloadQuality, true);
        nasReady.add(String(ep.vid));
      } else if (dup?.status === 'completed' && hasCompleteTaskFile(dup)) {
        await copyNasEpisode(dup, nasDestination);
        nasReady.add(String(ep.vid));
      } else if (target.status === 'conflict') throw new Error('所选目录已有无法确认的同名视频，未覆盖，请检查后重试');
    }
  }
  // No await follows this check until queue persistence, so active runs cannot be retargeted midway.
  if (nasDestination && episodes.some(ep => downloadTasks.some(task => String(task.hongguoInfo?.vid) === String(ep.vid) &&
      (task.status === 'downloading' || runningDownloads.has(task.id)) && task.savePath !== path.join(nasDestination.directory, nasEpisodeFilename(nasDestination, ep)))))
    throw new Error('该剧正在下载到其他位置，请先暂停下载，再选择新的保存文件夹');
  const root = (settings.root && String(settings.root).trim()) ? String(settings.root).trim() : app.getPath('downloads');
  const cleanSeriesTitle = sanitizeFolderName(seriesTitle) || '红果短剧';
  const downloadDir = nasDestination ? nasDestination.directory : seriesDownloadDir(root, seriesId, cleanSeriesTitle);
  // Derive every destination before touching queue state or disk, so one
  // malformed episode cannot half-enqueue the batch.
  const plan = episodes.map(ep => ({ ep,
    filename: nasDestination ? nasEpisodeFilename(nasDestination, ep) : uniqueEpisodeFilename(settings, cleanSeriesTitle, ep) }));
  if (!nasDestination) fs.mkdirSync(downloadDir, { recursive: true });
  const directoryIdentity = nasDestination ? null : readDirectoryIdentity(downloadDir);
  let metadataWarning = '';
  if (!nasDestination && settings.download_metadata === true) {
    try {
      const entry = seriesRegistry.find(item => String(item.series_id) === String(seriesId));
      const result = await prepareNasExport({ root: downloadDir, folderName: cleanSeriesTitle,
        series: entry || { series_id: seriesId, series_title: seriesTitle, cover: cover || episodes[0]?.cover || '' } });
      metadataWarning = result.warnings.join('；');
    } catch (_) { metadataWarning = '整剧封面或简介未能保存，视频下载不受影响；检查目录后可重新提交补齐'; }
  }

  if (directoryIdentity) validateDirectoryIdentity(directoryIdentity, path.join(downloadDir, 'directory-check'));
  const batchId = 'hongguobatch_' + randomUUID();
  const firstCover = cover || (episodes[0] && episodes[0].cover) || '';

  const batchInfo = {
    batchId,
    platform: 'hongguo',
    nickname: `《${cleanSeriesTitle}》`,
    avatar: firstCover,
    totalCount: episodes.length,
    createTime: Date.now(),
  };

  let created = 0;
  const changedTasks = [];
  const previousQueue = downloadQueue.slice();
  for (const { ep, filename } of plan) {
    const epIndexStr = String(ep.vid_index).padStart(3, '0');
    const finalPath = path.join(downloadDir, filename);

    // 已有同一集在队列/已完成，避免重复建任务
    const dup = downloadTasks.find(
      (t) => t.hongguoInfo && String(t.hongguoInfo.vid) === String(ep.vid)
    );
    if (dup) {
      changedTasks.push({ task: dup, previous: { ...dup } });
      if (!nasDestination) dup.metadataWarning = metadataWarning;
      if (!nasDestination && !dup.nasDestination && !dup.directoryIdentity && typeof dup.savePath === 'string' && fs.existsSync(path.dirname(dup.savePath)))
        dup.directoryIdentity = readDirectoryIdentity(path.dirname(dup.savePath));
      if (nasDestination) {
        Object.assign(dup, { savePath: finalPath, customDir: downloadDir, filename, nasDestination, downloadQuality, nasWarning: '', pathConflict: false });
        delete dup.nasTargets;
        if (nasReady.has(String(ep.vid)) && dup.status !== 'downloading' && !runningDownloads.has(dup.id)) {
          Object.assign(dup, { status: 'completed', progress: 100, endTime: Date.now() });
          delete dup.error;
          downloadQueue = downloadQueue.filter(task => task !== dup);
        }
      }
      // 已停止或失败的重新入队
      if (dup.status === 'stopped' || dup.status === 'failed' || (dup.status === 'completed' && !hasCompleteTaskFile(dup))) {
        repairTaskDestination(dup);
        dup.status = 'pending';
        dup.cancelled = false;
        dup.progress = 0;
        dup.receivedBytes = 0;
        dup.totalBytes = 0;
        dup.downloadQuality = downloadQuality;
        delete dup.actualQuality;
        delete dup.error;
        if (!downloadQueue.some((t) => t.id === dup.id)) downloadQueue.push(dup);
        created++;
      }
      continue;
    }

    const task = {
      id: randomUUID(),
      batchId,
      batchInfo,
      savePath: finalPath,
      customDir: downloadDir,
      // 列表只显示「剧名 + 集数」，分集剧情标题留在 hongguoInfo.ep_title，避免超长标题撑爆行。
      title: `《${cleanSeriesTitle}》第${epIndexStr}集`,
      filename,
      platform: 'hongguo',
      type: 'hongguo',
      downloadQuality,
      ...(metadataWarning ? { metadataWarning } : {}),
      ...(nasDestination ? { nasDestination } : {}),
      ...(directoryIdentity ? { directoryIdentity } : {}),
      status: nasReady.has(String(ep.vid)) ? 'completed' : 'pending',
      progress: nasReady.has(String(ep.vid)) ? 100 : 0,
      receivedBytes: 0,
      totalBytes: 0,
      startTime: Date.now(),
      videoInfo: {
        author: cleanSeriesTitle,
        title: `《${cleanSeriesTitle}》第${epIndexStr}集`,
        cover: ep.cover || firstCover,
        aweme_id: ep.vid,
      },
      hongguoInfo: {
        vid: ep.vid,
        series_id: seriesId,
        series_title: cleanSeriesTitle,
        vid_index: ep.vid_index,
        ep_title: ep.title,
      },
    };

    downloadTasks.unshift(task);
    if (task.status === 'pending') downloadQueue.push(task);
    sendToRenderer('download-task-added', task);
    if (task.status === 'pending') created++;
  }

  try { saveDownloadTasks(); }
  catch (error) {
    // An unpersisted submission must not start later through another queue action.
    downloadTasks = downloadTasks.filter(task => task.batchId !== batchId);
    restoreQueueTasks({ snapshots: changedTasks, previousQueue });
    throw error;
  }
  pumpQueue();
  return created;
}

const nasSubmissions = new Set();
ipcMain.handle('download-series-to-nas', async (_event, seriesId, quality, options = {}) => {
  const sid = String(seriesId || '');
  if (nasSubmissions.has(sid)) return { success: false, error: '本剧正在整理到 NAS，请等待本次提交完成' };
  nasSubmissions.add(sid);
  try {
    const entry = seriesRegistry.find(item => String(item.series_id) === sid);
    if (!entry?.episodes?.length) return { success: false, error: '未找到该剧档案，请先打开剧集' };
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: options.createFolder === true ? '选择 NAS 保存位置，将自动创建剧名文件夹' : '选择已挂载的 NAS 共享文件夹',
      buttonLabel: '保存到此目录', properties: ['openDirectory'],
    });
    if (selection.canceled || !selection.filePaths?.[0]) return { success: false, canceled: true };
    const folderName = `${sanitizeFolderName(entry.series_title) || '未命名短剧'}-${createHash('sha256').update(sid).digest('hex').slice(0, 12)}`;
    const { destination, warnings } = await prepareNasExport({ root: selection.filePaths[0], folderName, series: entry,
      createFolder: options.createFolder === true });
    const wanted = entry.episodes.filter(episode => !episode.locked);
    const locked = entry.episodes.length - wanted.length;
    if (locked) warnings.push(`${locked} 集已锁定，需在来源平台解锁后再下载`);
    const count = await enqueueEpisodes({ seriesId: sid, seriesTitle: entry.series_title, episodes: wanted,
      cover: entry.cover, quality, nasDestination: destination });
    const copied = wanted.filter(episode => downloadTasks.some(task => String(task.hongguoInfo?.series_id) === sid &&
      String(task.hongguoInfo?.vid) === String(episode.vid) && task.nasDestination?.directory === destination.directory &&
      task.status === 'completed' && hasCompleteTaskFile(task))).length;
    return { success: true, count, copied, warnings, directory: destination.directory };
  } catch (error) { return { success: false, error: error.message || 'NAS 下载提交失败，请检查共享目录后重试' }; }
  finally { nasSubmissions.delete(sid); }
});

ipcMain.handle('hongguo-download-batch', async (event, payload) => {
  try {
    const { seriesId, seriesTitle, episodes, quality, export: exportKinds } = payload || {};
    if (!Array.isArray(episodes) || episodes.length === 0) {
      return { success: false, error: '未选择集数' };
    }
    const count = await enqueueEpisodes({ seriesId, seriesTitle, episodes, quality });
    const kinds = normalizeTextExportKinds(exportKinds);
    const exportRequested = /^\d{6,30}$/.test(String(seriesId)) && Object.values(kinds).some(Boolean);
    const requestId = typeof payload.requestId === 'string' && payload.requestId.length <= 128 && payload.requestId
      ? payload.requestId : randomUUID();
    if (exportRequested) {
      trackMaintenance(Promise.resolve().then(() => {
        // Reuse persisted task destinations, including old settings and repaired filename conflicts.
        const destinations = episodes.map(ep => {
          const task = downloadTasks.find(item => String(item.hongguoInfo?.series_id) === String(seriesId)
            && String(item.hongguoInfo?.vid) === String(ep.vid));
          if (!task?.savePath) throw new Error('找不到分集下载路径，请重新提交');
          return { vid: String(task.hongguoInfo.vid), vid_index: task.hongguoInfo.vid_index, savePath: task.savePath };
        });
        const title = sanitizeFolderName(seriesTitle) || '红果短剧';
        return exportSeriesText({ seriesId: String(seriesId), seriesTitle, episodes: destinations, kinds,
          reviewsPath: path.join(path.dirname(destinations[0].savePath), `${title}.reviews.json`) });
      }).then(result => sendToRenderer('text-export-done', { ...result, requestId, seriesId, kinds }))
        .catch(error => sendToRenderer('text-export-done', {
          requestId, seriesId, kinds, failed: true, error: String(error?.message || error),
        })));
    }
    return { success: true, count, requested: episodes.length, exportRequested, requestId };
  } catch (error) {
    console.error('[Hongguo] 提交批量下载失败:', error.message);
    return { success: false, error: error.message };
  }
});

// 播放器里「下载本集」：按 series_id + vid_index 补单集
ipcMain.handle('download-single-episode', async (event, seriesId, vidIndex, quality) => {
  try {
    const entry = seriesRegistry.find((s) => String(s.series_id) === String(seriesId));
    if (!entry) return { success: false, error: '未找到该剧档案，请先解析一次' };
    const ep = entry.episodes.find((e) => Number(e.vid_index) === Number(vidIndex));
    if (!ep) return { success: false, error: '未找到该集' };
    const count = await enqueueEpisodes({
      seriesId: entry.series_id,
      seriesTitle: entry.series_title,
      episodes: [{ ...ep, cover: entry.cover }],
      cover: entry.cover,
      quality,
    });
    return { success: true, count };
  } catch (error) {
    console.error('[Player] 下载单集失败:', error.message);
    return { success: false, error: error.message };
  }
});

// ===== 观看记录与更新检测 =====
let historyRefresh = null;
const historyItemChecks = new Map();
const historySequelPending = new Map();
const historySequelCache = new Map();
const accountResumePositions = new Map();
const HISTORY_CHECK_INTERVAL = 6 * 60 * 60 * 1000;
const HISTORY_COMPLETED_LOW_INTERVAL = 24 * 60 * 60 * 1000;
const HISTORY_SEQUEL_INTERVAL = 24 * 60 * 60 * 1000;
const HISTORY_BATCH_BUDGET = 90 * 1000;
const HISTORY_ITEM_TIMEOUT = 10 * 1000;
const HISTORY_SEQUEL_TIMEOUT = 12 * 1000;
const HISTORY_GROUP_CONCURRENCY = 2;
const HISTORY_EPISODE_CONCURRENCY = 2;
const HISTORY_SEQUEL_CACHE_TTL = 30 * 60 * 1000;
const HISTORY_SEQUEL_FAILURE_TTL = 5 * 60 * 1000;
const HISTORY_SCOPES = new Set(['all', 'latest', 'unfinished', 'skip-completed-low']);

function historyRows() {
  return watchHistory.listHistory(seriesRegistry, store.getPlayback(), getCurrentSettings().watch_sequels_enabled !== false);
}

let accountService = null;
let accountWebSession = null;
let accountCookieCleanup = null;
function getAccountWebSession() {
  accountWebSession ||= session.fromPartition('hongguo-account-login', { cache: false });
  return accountWebSession;
}

async function clearAccountCookies() {
  let failures = 0;
  const operations = [];
  if (accountWebSession) operations.push(Promise.resolve()
    .then(() => accountWebSession.clearStorageData({ storages: ['cookies'] }))
    .catch(() => { failures++; }));
  operations.push((async () => {
    let cookies;
    try { cookies = await session.defaultSession.cookies.get({}); }
    catch { failures++; return; }
    if (!Array.isArray(cookies)) { failures++; return; }
    await Promise.all(cookies
      .filter(cookie => /(?:^|\.)hongguoduanju\.com$/i.test(String(cookie.domain || '')))
      .map(async cookie => {
        const host = String(cookie.domain || '').replace(/^\./, '');
        if (!host) return;
        try { await session.defaultSession.cookies.remove(`https://${host}${cookie.path || '/'}`, cookie.name); }
        catch { failures++; }
      }));
  })());
  const settled = await Promise.allSettled(operations);
  failures += settled.filter(result => result.status === 'rejected').length;
  if (failures) throw Object.assign(new Error('登录态清理未完成，请重试退出账号'), {
    code: 'ACCOUNT_STORAGE_ERROR', failedOperations: failures,
  });
}

function getAccountService() {
  if (!accountService) {
    accountCookieCleanup = clearAccountCookies().catch(error => console.warn('[Account] 清除旧登录 Cookie 失败:', accountSafeMessage(error)));
    accountService = createAccountService({
      filePath: path.join(app.getPath('userData'), 'account-session.bin'), safeStorage,
      webRequest: accountWebRequest,
      onAccountExpired: ({ code } = {}) => {
        clearAccountCookies().catch(error => console.warn('[Account] 清除登录 Cookie 失败:', accountSafeMessage(error)));
        hongguo.getPlaybackManager?.().invalidateAccount();
        accountResumePositions.clear();
        sendToRenderer('account-updated', { signedIn: false,
          faultCode: classifyPlaybackError({ code }, { stage: 'source' }) || 'ACCOUNT_EXPIRED' });
      },
    });
  }
  return accountService;
}

async function playbackDiagnosticSnapshot() {
  const account = await accountAction(service => service.status());
  const profile = require('./src/native/playback-profiles').getPlaybackProfileStatus();
  const device = require('./src/native/app-source').getPlaybackIdentityStatus();
  return hongguo.playbackDiagnostics.snapshot({ account, profile, device });
}

ipcMain.handle('get-playback-diagnostics', async () => ({ success: true, diagnostics: await playbackDiagnosticSnapshot() }));
ipcMain.handle('check-playback-account', async () => {
  const result = await accountAction(service => service.checkSession({ force: true }));
  sendToRenderer('account-updated', { signedIn: result.signedIn === true });
  return { success: result.success !== false, diagnostics: await playbackDiagnosticSnapshot(),
    ...(result.lastErrorCode ? { faultCode: result.lastErrorCode } : {}) };
});

ipcMain.handle('report-playback-state', async (_event, payload = {}) => ({ success: playbackStateReporter.report(payload) }));

let playbackConnectionTest;
ipcMain.handle('test-playback-connection', async (_event, options = {}) => {
  if (playbackConnectionTest) return playbackConnectionTest;
  const controller = new AbortController();
  playbackConnectionTest = trackOnlineWork(controller, (async () => {
    const timer = setTimeout(() => controller.abort(), 45000);
    const checks = { source: 'not-tested', media: 'not-tested', decode: 'not-tested' };
    let upstream;
    try {
      const catalog = await awaitMediaOperation(require('./src/native/catalog').browseList({ forceRefresh: true, signal: controller.signal }), controller.signal);
      const rows = catalog.results || [];
      if (!catalog.success || !rows.length) throw Object.assign(new Error('目录暂不可用'), { code: 'SOURCE_UNAVAILABLE' });
      const seriesId = rows[Math.floor(Math.random() * rows.length)].series_id;
      const details = await awaitMediaOperation(hongguo.fetchEpisodeList(seriesId, { signal: controller.signal, deadline: Date.now() + 20000 }), controller.signal);
      const episode = details.episodes.find(item => item.locked !== true);
      if (!episode) throw Object.assign(new Error('没有公开可用分集'), { code: 'ACCOUNT_REQUIRED' });
      let authorization;
      if (options.authorizationProbe === true) {
        const service = getAccountService();
        authorization = {
          web: await service.probeOfficialPlayback({ seriesId, vid: episode.vid, signal: controller.signal }),
          webApi: await service.probeOfficialWebPlaybackApi({ seriesId, vid: episode.vid, signal: controller.signal }),
          app: await service.probeOfficialAppPlayback({ vid: episode.vid, signal: controller.signal }),
        };
      }
      const info = await hongguo.fetchPlayUrlSingle(episode.vid, seriesId, { force: true, signal: controller.signal });
      if (!info.url) throw Object.assign(new Error('取源失败'), { code: info.code, faultCode: info.faultCode, sources: info.sources, authorization });
      checks.source = 'passed';
      // A bounded media read checks transport only. Decryption/decoding need the actual player.
      upstream = await requestMedia(info, { signal: controller.signal, headers: { Range: 'bytes=0-65535' } });
      let bytes = 0;
      for await (const chunk of upstream.data) { bytes += chunk.length; if (bytes >= 65536) break; }
      if (!bytes) throw Object.assign(new Error('媒体为空'), { code: 'MEDIA_TRANSFER_ERROR' });
      checks.media = 'partial';
      return { success: true, checks, diagnostics: await playbackDiagnosticSnapshot(), ...(authorization ? { authorization } : {}) };
    } catch (error) {
      const stage = checks.source === 'passed' ? 'media' : 'source';
      checks[stage] = 'failed';
      const faultCode = controller.signal.aborted ? 'NETWORK_TIMEOUT' : classifyPlaybackError(error, { stage });
      hongguo.playbackDiagnostics.record({ event: 'failure', stage, faultCode });
      return { success: false, faultCode, checks, diagnostics: await playbackDiagnosticSnapshot(),
        ...(error.authorization ? { authorization: error.authorization } : {}) };
    } finally { clearTimeout(timer); upstream?.data?.destroy(); }
  })()).finally(() => { playbackConnectionTest = null; });
  return playbackConnectionTest;
});

ipcMain.handle('export-playback-diagnostics', async () => trackMaintenance((async () => {
  const diagnostics = await playbackDiagnosticSnapshot();
  const result = await dialog.showSaveDialog(mainWindow, {
    title: '导出播放诊断报告',
    defaultPath: path.join(app.getPath('downloads'), `hongguo-playback-diagnostics-${Date.now()}.json`),
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (result.canceled || !result.filePath) return { success: true, cancelled: true };
  await fsp.writeFile(result.filePath, JSON.stringify(diagnostics, null, 2), { mode: 0o600 });
  return { success: true };
})()));

async function accountWebRequest(url, options = {}) {
  const response = await getAccountWebSession().fetch(url, {
    method: options.method || 'GET', headers: options.headers || {}, redirect: 'manual',
    body: options.body,
    signal: options.signal || AbortSignal.timeout(12000), credentials: 'omit',
  });
  const headers = {};
  for (const [name, value] of response.headers) headers[name] = value;
  const cookies = response.headers.getSetCookie?.();
  if (cookies?.length) headers['set-cookie'] = cookies;
  return { status: response.status, headers, data: await response.text() };
}

async function accountAction(action) {
  try { const service = getAccountService(); await accountCookieCleanup; return await action(service); }
  catch (error) {
    const message = accountSafeMessage(error);
    console.warn('[Account]', message);
    return { success: false, error: message };
  }
}

function historyOptions(value) {
  const raw = typeof value === 'boolean' ? { force: value } : (value && typeof value === 'object' ? value : {});
  return { force: raw.force === true, scope: HISTORY_SCOPES.has(raw.scope) ? raw.scope : 'all' };
}

function historyGroups(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = watchHistory.familyKey(row) || `series:${row.series_id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()];
}

function historyFamilyRows(allRows, row) {
  const key = watchHistory.familyKey(row);
  return key ? allRows.filter(item => watchHistory.familyKey(item) === key) : [row];
}

function historyScopeRows(rows, scope) {
  if (scope === 'latest') return rows.filter(row => row.isLatestSeason);
  if (scope === 'unfinished') return rows.filter(row => !row.completed);
  if (scope === 'skip-completed-low') return rows.filter(row => !(row.completed && !row.isLatestSeason));
  return rows;
}

function historyInterval(row) {
  return row.completed && !row.isLatestSeason ? HISTORY_COMPLETED_LOW_INTERVAL : HISTORY_CHECK_INTERVAL;
}

function historyPriority(row) {
  if (row.hasUpdates) return 0;
  if (!row.completed) return 1;
  if (row.isLatestSeason) return 2;
  return 3;
}

function historyDeadline(ms) {
  return Date.now() + ms;
}

function historyTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), Math.max(1, ms)); }),
  ]).finally(() => clearTimeout(timer));
}

async function runHistoryPool(items, concurrency, worker, deadline = 0) {
  let cursor = 0;
  const width = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: width }, async () => {
    while (cursor < items.length) {
      if (deadline && Date.now() >= deadline) return;
      const item = items[cursor++];
      await worker(item);
    }
  }));
}

function historySequelResult(series, deadline, retryFailed = false) {
  const key = watchHistory.familyKey(series) || `series:${series.series_id}`;
  const now = Date.now();
  let cached = historySequelCache.get(key);
  if (retryFailed && cached && (cached.result?.success !== true || cached.result?.partial === true)) {
    historySequelCache.delete(key);
    cached = null;
  }
  if (cached && cached.expires > now) return Promise.resolve(cached.result);
  if (historySequelPending.has(key)) return historySequelPending.get(key);
  const task = (async () => {
    const searchDeadline = Math.min(deadline || historyDeadline(HISTORY_SEQUEL_TIMEOUT), historyDeadline(HISTORY_SEQUEL_TIMEOUT));
    const local = watchHistory.findSequels(series, seriesRegistry.filter(item => !item.forgotten));
    let result;
    try {
      result = await historyTimeout(seriesSearch.findSeriesSequels(series, seriesRegistry.filter(item => !item.forgotten),
        (keyword, call) => searchAtSource(keyword, {
          source: watchHistory.sourceOf(String(series.series_id)), deadline: searchDeadline, ...(call || {}),
        }), { deadline: searchDeadline }), Math.max(1000, searchDeadline - Date.now()), '续作搜索超时');
    } catch (error) {
      result = { success: false, results: local, candidates: local, partial: true, error: error.message };
    }
    const ok = result?.success === true && result?.partial !== true;
    historySequelCache.set(key, {
      result, expires: Date.now() + (ok ? HISTORY_SEQUEL_CACHE_TTL : HISTORY_SEQUEL_FAILURE_TTL),
    });
    if (historySequelCache.size > 64) historySequelCache.delete(historySequelCache.keys().next().value);
    return result;
  })().finally(() => historySequelPending.delete(key));
  historySequelPending.set(key, task);
  return task;
}

function historyContext(rows, allRows, force, deadline, retryFailed = false) {
  const familyRows = historyFamilyRows(allRows, rows[0]);
  const latest = familyRows.reduce((best, row) => watchHistory.seasonOf(row) > watchHistory.seasonOf(best) ? row : best, familyRows[0]);
  const sequelDue = new Set();
  if (getCurrentSettings().watch_sequels_enabled !== false) {
    for (const row of rows) {
      const previous = store.getPlayback()[String(row.series_id)];
      if (force || Date.now() - (previous?.lastSequelCheckAt || 0) >= HISTORY_SEQUEL_INTERVAL) sequelDue.add(String(row.series_id));
    }
  }
  const latestSeries = seriesRegistry.find(item => String(item.series_id) === String(latest.series_id));
  const sequelPromise = sequelDue.size && latestSeries && watchHistory.sourceOf(String(latestSeries.series_id))
    ? historySequelResult(latestSeries, deadline, retryFailed) : null;
  return { sequelDue, sequelPromise, deadline, notifiedSequelIds: new Set() };
}

async function checkHistoryRow(row, context) {
  const sid = String(row.series_id);
  if (historyItemChecks.has(sid)) return historyItemChecks.get(sid);
  const task = (async () => {
    const itemDeadline = Math.min(context.deadline, historyDeadline(HISTORY_ITEM_TIMEOUT));
    try {
      const fresh = await historyTimeout(hongguo.fetchEpisodeList(sid, { force: true, deadline: itemDeadline }),
        Math.max(1, itemDeadline - Date.now()), '分集更新检查超时');
      if (!Array.isArray(fresh?.episodes) || !fresh.episodes.length) throw new Error('来源没有返回分集，请稍后重试');

      let sequelResponse = null;
      if (context.sequelPromise && context.sequelDue.has(sid)) sequelResponse = await context.sequelPromise;

      // Re-read after network waits: a concurrent player save or episode refresh must not be rolled back.
      const map = store.getPlayback();
      if (!map[sid]) return { status: 'skipped' };
      const currentSeries = seriesRegistry.find(item => String(item.series_id) === sid);
      if (!currentSeries) return { status: 'skipped' };
      const previousRecord = map[sid];
      const next = watchHistory.applyEpisodeUpdate(previousRecord, currentSeries, fresh);
      if (sequelResponse) {
        const candidates = watchHistory.findSequels(currentSeries, sequelResponse.candidates || sequelResponse.results || []);
        const combined = new Map((previousRecord.sequels || []).map(item => [item.series_id, item]));
        for (const item of candidates) combined.set(item.series_id, item);
        next.sequels = [...combined.values()].slice(-20);
        next.similarSeries = watchHistory.findSimilarSeries(currentSeries,
          [...(Array.isArray(previousRecord.similarSeries) ? previousRecord.similarSeries : []), ...(sequelResponse.candidates || sequelResponse.results || [])]);
        next.lastSequelCheckError = sequelResponse.partial ? (sequelResponse.error || '请稍后重试') : '';
        if (sequelResponse.success === true && sequelResponse.partial !== true) next.lastSequelCheckAt = Date.now();
      }
      next.lastCheckError = next.lastSequelCheckError ? `续作检查未完成：${next.lastSequelCheckError}` : '';
      const newEpisodes = next.knownTotal > (previousRecord.knownTotal ?? currentSeries.total ?? currentSeries.episodes?.length ?? 0);
      const knownSequels = new Set((previousRecord.sequels || []).map(item => item.series_id));
      const rowCandidates = sequelResponse
        ? watchHistory.findSequels(currentSeries, sequelResponse.candidates || sequelResponse.results || [])
        : [];
      const newSequel = sequelResponse?.success === true && rowCandidates.some(item => !knownSequels.has(item.series_id));
      if (fresh.episodes.length >= (currentSeries.episodes?.length || 0)) {
        const wasDismissed = currentSeries.dismissed === true;
        const wasForgotten = currentSeries.forgotten === true;
        upsertSeriesRegistry(fresh);
        if (wasDismissed) {
          Object.assign(seriesRegistry.find(item => String(item.series_id) === sid), { dismissed: true, forgotten: wasForgotten });
          saveSeriesRegistry();
        }
      }
      map[sid] = next;
      store.savePlayback(map);
      const settings = getCurrentSettings();
      const unseenSequels = rowCandidates.filter(item => !knownSequels.has(item.series_id) && !context.notifiedSequelIds.has(item.series_id));
      for (const item of unseenSequels) context.notifiedSequelIds.add(item.series_id);
      if ((newEpisodes || unseenSequels.length) && settings.watch_notifications_enabled === true && Notification?.isSupported()) {
        try {
          const title = currentSeries.series_title || fresh.series_title || '短剧';
          const notification = new Notification({ title: `${title} 有更新`,
            body: newEpisodes ? `已更新至 ${next.knownTotal} 集，打开观看记录继续看。` : '发现疑似新一季，打开观看记录查看。' });
          notification.on('click', () => {
            if (!mainWindow || mainWindow.isDestroyed()) createWindow();
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show(); mainWindow.focus();
            sendToRenderer('navigate', { page: 'history' });
          });
          notification.show();
        } catch (error) { console.warn('[History] 系统通知不可用:', error.message); }
      }
      return { status: 'checked', hasUpdates: newEpisodes || newSequel,
        error: next.lastEpisodeCheckError || next.lastSequelCheckError || '' };
    } catch (error) {
      const map = store.getPlayback();
      if (map[sid]) {
        map[sid] = { ...map[sid], lastCheckedAt: Date.now(), lastEpisodeCheckError: error.message,
          lastSequelCheckError: map[sid].lastSequelCheckError || '', lastCheckError: error.message };
        store.savePlayback(map);
      }
      return { status: 'failed', error: error.message };
    }
  })().finally(() => historyItemChecks.delete(sid));
  historyItemChecks.set(sid, task);
  return task;
}

async function refreshWatchHistory(forceOrOptions = false) {
  if (historyRefresh) return historyRefresh;
  const options = historyOptions(forceOrOptions);
  if (!options.force && getCurrentSettings().watch_updates_enabled === false) {
    return { success: true, checked: 0, failed: 0, remaining: 0, disabled: true };
  }
  historyRefresh = (async () => {
    const now = Date.now();
    const allRows = historyRows();
    const scoped = historyScopeRows(allRows, options.scope);
    const eligible = scoped.filter(item => options.force || now - item.lastCheckedAt >= historyInterval(item));
    const groups = historyGroups(eligible).sort((a, b) => {
      const priority = rows => Math.min(...rows.map(historyPriority));
      return priority(a) - priority(b) || Math.max(...b.map(row => row.updatedAt)) - Math.max(...a.map(row => row.updatedAt));
    });
    const deadline = historyDeadline(HISTORY_BATCH_BUDGET);
    const processed = new Set();
    let checked = 0, failed = 0, skipped = 0;
    sendToRenderer('watch-history-progress', { phase: 'start', total: eligible.length, checked, failed, current: '', remaining: eligible.length });
    await runHistoryPool(groups, HISTORY_GROUP_CONCURRENCY, async group => {
      if (Date.now() >= deadline) return;
      const context = historyContext(group, allRows, options.force, deadline, options.force);
      await runHistoryPool(group, HISTORY_EPISODE_CONCURRENCY, async row => {
        const result = await checkHistoryRow(row, context);
        processed.add(String(row.series_id));
        if (result.status === 'checked') { checked++; if (result.error) failed++; }
        else if (result.status === 'failed') failed++;
        else skipped++;
        const remaining = eligible.filter(item => !processed.has(String(item.series_id))).length;
        sendToRenderer('watch-history-progress', {
          phase: 'running', total: eligible.length, checked, failed, skipped, current: row.series_title, remaining,
        });
      }, deadline);
    }, deadline);
    const remaining = eligible.filter(item => !processed.has(String(item.series_id))).length;
    sendToRenderer('watch-history-progress', { phase: 'done', total: eligible.length, checked, failed, skipped, current: '', remaining });
    sendToRenderer('watch-history-updated', {});
    return { success: true, checked, failed, skipped, remaining, total: eligible.length, scope: options.scope };
  })().catch(error => ({ success: false, error: error.message })).finally(() => { historyRefresh = null; });
  return historyRefresh;
}

ipcMain.handle('remove-watch-history', async (_event, seriesId) => {
  try {
    const map = { ...store.getPlayback() };
    delete map[String(seriesId)];
    store.savePlayback(map);
    sendToRenderer('watch-history-updated', { removedSeriesId: String(seriesId) });
    return { success: true };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('remove-watch-history-batch', async (_event, seriesIds) => {
  try {
    if (!Array.isArray(seriesIds)) return { success: false, error: '观看记录编号格式无效' };
    const ids = [...new Set(seriesIds
      .filter(id => typeof id === 'string' || typeof id === 'number')
      .map(id => String(id).trim())
      .filter(Boolean))];
    const map = { ...store.getPlayback() };
    let count = 0;
    for (const id of ids) {
      if (!Object.hasOwn(map, id)) continue;
      delete map[id];
      count++;
    }
    store.savePlayback(map);
    sendToRenderer('watch-history-updated', { removedSeriesIds: ids });
    return { success: true, count };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('get-watch-history', async () => ({ success: true, results: historyRows() }));
ipcMain.handle('refresh-watch-history', async (_event, options) => refreshWatchHistory({ force: true, scope: options?.scope }));
ipcMain.handle('check-watch-history-item', async (_event, seriesId) => {
  const sid = String(seriesId || '');
  const allRows = historyRows();
  const row = allRows.find(item => String(item.series_id) === sid);
  if (!row) return { success: false, error: '未找到这条观看记录，请刷新后重试。' };
  const context = historyContext([row], allRows, true, historyDeadline(HISTORY_ITEM_TIMEOUT + HISTORY_SEQUEL_TIMEOUT), true);
  const result = await checkHistoryRow(row, context);
  sendToRenderer('watch-history-updated', {});
  return { success: result.status !== 'failed', checked: result.status === 'checked' ? 1 : 0,
    failed: result.status === 'failed' || result.error ? 1 : 0, status: result.status, error: result.error || '' };
});
ipcMain.handle('acknowledge-watch-updates', async (_event, seriesId, snapshot) => {
  try {
    const map = store.getPlayback();
    const sid = String(seriesId);
    if (map[sid]) { map[sid] = watchHistory.acknowledge(map[sid], snapshot); store.savePlayback(map); }
    sendToRenderer('watch-history-updated', {});
    return { success: true };
  } catch (error) { return { success: false, error: error.message }; }
});

let accountLoginWindow = null;
ipcMain.handle('open-account-web-login', async () => {
  if (accountLoginWindow && !accountLoginWindow.isDestroyed()) { accountLoginWindow.focus(); return { success: true }; }
  getAccountService();
  await accountCookieCleanup;
  if (accountLoginWindow && !accountLoginWindow.isDestroyed()) { accountLoginWindow.focus(); return { success: true }; }
  getAccountService().cancelLogin();
  const win = new BrowserWindow({ width: 1000, height: 760, title: '红果官网登录', webPreferences: {
    session: getAccountWebSession(), contextIsolation: true, nodeIntegration: false, sandbox: true,
  } });
  accountLoginWindow = win;
  const official = value => { try { const url = new URL(value); return url.protocol === 'https:' && (url.hostname === 'hongguoduanju.com' || url.hostname.endsWith('.hongguoduanju.com')); } catch { return false; } };
  for (const name of ['will-navigate', 'will-redirect']) win.webContents.on(name, (event, url) => { if (!official(url)) event.preventDefault(); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const observer = require('./src/native/account-web-login').createWebLoginObserver({
    readCookies: () => getAccountWebSession().cookies.get({ url: 'https://hongguoduanju.com/' }),
    complete: (cookie, metadata) => accountAction(service => service.completeWebLogin(cookie, metadata)),
    cancel: () => getAccountService().cancelLogin(),
    onSignedIn: () => {
      sendToRenderer('account-updated', { signedIn: true });
      if (!win.isDestroyed()) win.close();
    },
    onError: error => console.warn('[Account]', accountSafeMessage(error)),
  });
  const changed = () => { void observer.inspect(); };
  getAccountWebSession().cookies.on('changed', changed);
  win.on('closed', () => {
    observer.close();
    getAccountWebSession().cookies.removeListener('changed', changed);
    if (accountLoginWindow === win) accountLoginWindow = null;
  });
  win.webContents.on('did-finish-load', changed);
  await win.loadURL('https://hongguoduanju.com/');
  return { success: true };
});

ipcMain.handle('get-account-status', async () => accountAction(service => service.status()));
ipcMain.handle('start-account-login', async () => {
  if (accountLoginWindow && !accountLoginWindow.isDestroyed()) accountLoginWindow.close();
  getAccountService().cancelLogin();
  await clearAccountCookies();
  return accountAction(service => service.startLogin());
});
ipcMain.handle('poll-account-login', async (_event, loginId) => {
  const result = await accountAction(service => service.pollLogin(String(loginId || '')));
  if (!result.success) await clearAccountCookies();
  if (result.status === 'signed-in') sendToRenderer('account-updated', { signedIn: true });
  return result;
});
ipcMain.handle('cancel-account-login', async (_event, loginId) => {
  const result = await accountAction(service => service.cancelLogin(String(loginId || '')));
  await clearAccountCookies();
  return result;
});
ipcMain.handle('logout-account', async () => {
  if (accountLoginWindow && !accountLoginWindow.isDestroyed()) accountLoginWindow.close();
  const result = await accountAction(service => service.logout());
  hongguo.getPlaybackManager?.().invalidateAccount();
  accountResumePositions.clear();
  try { await clearAccountCookies(); }
  catch (error) {
    console.warn('[Account] 清除登录 Cookie 失败:', accountSafeMessage(error));
    result.success = false;
    result.error = '登录态清理未完成，请重试退出账号';
  }
  sendToRenderer('account-updated', { signedIn: false });
  return result;
});
ipcMain.handle('get-account-history', async (_event, options) => accountAction(service => service.history({ refresh: options?.refresh === true })));
ipcMain.handle('play-account-history', async (_event, seriesId) => {
  try {
    const sid = String(seriesId || '');
    if (!/^\d{1,30}$/.test(sid)) return { success: false, error: 'APP 观看记录编号无效' };
    const service = getAccountService();
    let row = service.row(sid);
    if (!row) {
      const refreshed = await service.refreshHistory();
      if (!refreshed.success) return refreshed;
      row = service.row(sid);
    }
    if (!row) return { success: false, error: 'APP 观看记录已变化，请刷新后重试' };
    let entry = seriesRegistry.find(item => String(item.series_id) === sid);
    if (!entry) {
      const data = await hongguo.fetchEpisodeList(sid);
      entry = upsertSeriesRegistry(data);
    }
    if (!entry || !entry.episodes?.length) return { success: false, error: '暂时无法读取这部剧的分集' };
    const episode = entry.episodes.find(item => String(item.vid) === String(row.episode_id))
      || (row.vid_index > 0 ? entry.episodes.find(item => Number(item.vid_index) === row.vid_index) : null);
    if (!episode) return { success: false, error: 'APP 进度对应的分集已变化，请先在 APP 中重新打开这部剧' };
    if (episode.locked) return { success: false, error: 'APP 进度对应的分集暂不可播放' };
    if (entry.dismissed) {
      entry.dismissed = false;
      entry.forgotten = false;
      saveSeriesRegistry();
    }
    accountResumePositions.set(sid, {
      vid_index: Number(episode.vid_index),
      currentTime: Math.max(0, Number(row.currentTime) || 0),
      updatedAt: Number(row.updatedAt) || Date.now(),
    });
    return navigateToPlayer({ seriesId: sid, vidIndex: episode.vid_index, resume: true });
  } catch (error) {
    accountResumePositions.delete(String(seriesId || ''));
    return { success: false, error: accountSafeMessage(error, '打开 APP 观看记录失败') };
  }
});

// ===== IPC：设置 =====
ipcMain.handle('select-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
  if (result.canceled) return null;
  return result.filePaths[0];
});

const SETTINGS_KEYS = ['locale', 'root', 'name_format', 'max_concurrent', 'download_quality', 'download_metadata', 'export_text', 'auto_delete_watched', 'compat_mode', 'cache_next_episode', 'picture_in_picture_mode', 'show_danmaku_controls', 'gpu_safe_mode', 'app_updates_enabled', 'watch_updates_enabled', 'watch_sequels_enabled', 'watch_notifications_enabled', 'search_app_enabled', 'close_to_tray', 'proxy_enabled', 'proxy_mode', 'proxy_host', 'proxy_port', 'proxy_username', 'proxy_password'];

function normalizeTextExportKinds(value) {
  return { danmaku: value?.danmaku === true, comments: value?.comments === true, reviews: value?.reviews === true };
}

function settingsForRenderer(settings) {
  const copy = { ...settings };
  copy.proxy_password_set = copy.proxy_password_set === true || !!copy.proxy_password;
  delete copy.proxy_password;
  return copy;
}

function applyEditableSettings(current, incoming) {
  const source = normalizeProxySettings(incoming && typeof incoming === 'object' ? incoming : {});
  if (Object.prototype.hasOwnProperty.call(source, 'locale')
    && !['auto', 'zh-CN', 'en-US'].includes(source.locale)) throw new Error('不支持的语言设置');
  if (Object.prototype.hasOwnProperty.call(source, 'picture_in_picture_mode')
    && !['native', 'custom'].includes(source.picture_in_picture_mode)) throw new Error('不支持的画中画小窗模式');
  const merged = { ...current };
  for (const key of SETTINGS_KEYS) {
    if (key === 'proxy_password') continue;
    if (Object.prototype.hasOwnProperty.call(source, key)) merged[key] = source[key];
  }
  if (Object.prototype.hasOwnProperty.call(source, 'export_text')) merged.export_text = normalizeTextExportKinds(source.export_text);
  if (Object.prototype.hasOwnProperty.call(source, 'gpu_safe_mode')) {
    merged.gpu_safe_mode = source.gpu_safe_mode === true;
    // 用户明确改动或关闭后，不再保留“自动开启”的来源标记。
    if (merged.gpu_safe_mode !== (current.gpu_safe_mode === true) || !merged.gpu_safe_mode) merged.gpu_safe_mode_auto = false;
  }
  if (Object.prototype.hasOwnProperty.call(source, 'close_to_tray')) merged.close_to_tray = source.close_to_tray === true;
  if (source.clear_proxy_password === true) merged.proxy_password = '';
  else if (typeof source.proxy_password === 'string' && source.proxy_password.length > 0) merged.proxy_password = source.proxy_password;
  else merged.proxy_password = current.proxy_password || '';
  merged.custom_sources = current.custom_sources;
  return merged;
}

ipcMain.handle('get-settings', async () => settingsForRenderer(getCurrentSettings()));

async function saveSettings(settings) {
  try {
    const current = getCurrentSettings();
    const wasCheckingUpdates = current.app_updates_enabled !== false;
    const merged = applyEditableSettings(current, settings);
    merged.download_quality = normalizeDownloadQuality(merged.download_quality);
    validateProxyDraft(merged);
    // 先让代理真正生效，再落盘；任一步失败都恢复旧代理，避免坏配置锁死下次启动。
    try { await applyProxyWithTimeout(merged, 15000); }
    catch (error) {
      try { await applyProxyWithTimeout(current, 5000); } catch (_) { /* 旧配置也可能已不可用 */ }
      throw error;
    }
    // Window/source preferences may change while the native proxy operation is pending.
    const latest = applyEditableSettings(getCurrentSettings(), settings);
    latest.download_quality = merged.download_quality;
    try { store.saveSettings(latest, { clearProxyPassword: settings?.clear_proxy_password === true && !String(settings?.proxy_password || '') }); }
    catch (error) {
      try { await applyProxyWithTimeout(current, 5000); } catch (_) { /* 旧配置也可能已不可用 */ }
      throw error;
    }
    if (merged.app_updates_enabled === false) {
      updateDownloadGeneration++;
      appUpdateInstaller?.cancel();
    }
    if (wasCheckingUpdates !== (merged.app_updates_enabled !== false)) {
      sendToRenderer('app-update-preference', merged.app_updates_enabled !== false);
    }
    getCurrentSettings(); // 刷新并发数
    proxyStartupFallback = false;
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// 退出前必须等这些维护操作落盘：删除文件后立即退出会留下「文件已删、任务记录还在」的错位。
const maintenanceOps = new Set();
function trackMaintenance(promise) {
  let tracked;
  tracked = Promise.resolve(promise).finally(() => maintenanceOps.delete(tracked));
  maintenanceOps.add(tracked);
  return tracked;
}

let settingsSaveQueue = Promise.resolve();
// 只在真正有保存请求在途时计入退出等待；否则恒定存在的已决 promise 会让每次退出都走清理路径。
let settingsSaving = 0;
ipcMain.handle('save-settings', (_event, settings) => {
  settingsSaving++;
  const result = settingsSaveQueue.then(() => saveSettings(settings));
  settingsSaveQueue = result.catch(() => {});
  return result.finally(() => { settingsSaving--; });
});

// ===== IPC：数据备份恢复（data.json 损坏只读时的受控出口）=====
ipcMain.handle('get-storage-recovery', () => {
  try { return store.getRecoveryInfo?.() || { available: false }; }
  catch { return { available: false }; }
});
ipcMain.handle('restore-storage-backup', () => {
  const result = settingsSaveQueue.then(() => {
    const restored = store.restoreFromBackup?.(true) || { success: false, error: '当前版本不支持备份恢复。' };
    if (restored.success) {
      // 恢复成功后旧会话缓存已失效：提示重启加载，期间保存仍被只读保护拦下，不会覆盖恢复结果。
      storageError = { error: '备份已恢复为当前数据文件；请重启应用加载恢复后的资料。', recovery: { available: false } };
      sendToRenderer('storage-error', storageError);
    }
    return restored;
  });
  settingsSaveQueue = result.catch(() => {});
  return result;
});

// ===== IPC：网络代理 =====
ipcMain.handle('get-proxy-status', async () => {
  const settings = getCurrentSettings();
  const resolved = resolveProxyConfig(settings);
  return {
    enabled: settings.proxy_enabled === true,
    mode: resolved.mode,
    url: publicProxyUrl(resolved.url),
    effective: resolved.mode !== 'direct' && !!resolved.url,
  };
});

// 用当前表单值实测代理是否连通（未保存也能测）
ipcMain.handle('test-proxy', async (event, draft) => {
  const settings = applyEditableSettings(getCurrentSettings(), draft);
  const resolved = resolveProxyConfig(settings);
  try { validateProxyDraft(settings); }
  catch (error) { return { success: false, error: error.message }; }
  if (resolved.mode === 'custom' && !resolved.url) {
    return { success: false, error: '请填写完整的代理地址与端口' };
  }

  // 只测 API/下载路由。system 使用启动快照，避免未保存的草稿读到当前手动/直连环境。
  let proxyOption = false;
  if (resolved.url) {
    try { proxyOption = axiosProxyOptionFromUrl(resolved.url); }
    catch (_) { return { success: false, error: '代理地址格式无效' }; }
  }

  const started = Date.now();
  try {
    const res = await axios.get('https://www.baidu.com', {
      timeout: 12000,
      proxy: proxyOption,
      headers: { 'User-Agent': 'Mozilla/5.0' },
      validateStatus: () => true,
    });
    const ms = Date.now() - started;
    if (res.status >= 200 && res.status < 400) {
      return {
        success: true,
        elapsed: ms,
        mode: resolved.mode,
        via: publicProxyUrl(resolved.url) || '(直连)',
        message: `API/下载连通正常（HTTP ${res.status}，耗时 ${ms}ms）`,
      };
    }
    return { success: false, error: `请求返回 HTTP ${res.status}（耗时 ${ms}ms）` };
  } catch (error) {
    const ms = Date.now() - started;
    const code = (error && error.code) || '';
    let hint = publicProxyError(error.message, settings, resolved);
    if (code === 'ECONNREFUSED') hint = '代理端口拒绝连接，请确认代理软件已启动、端口填写正确';
    else if (code === 'ETIMEDOUT' || code === 'ECONNABORTED') hint = '连接超时，请检查代理地址/端口或代理是否可用';
    else if (code === 'ENOTFOUND') hint = '无法解析代理地址，请检查主机名';
    else if (/407/.test(hint)) hint = '代理需要认证，请填写用户名与密码';
    return { success: false, error: `${hint}（耗时 ${ms}ms）`, code };
  }
});

// ===== IPC：下载管理 =====
ipcMain.handle('get-download-tasks', () => {
  const STATUS_ORDER = {
    downloading: 0,
    pending: 1,
    failed: 2,
    stopped: 3,
    completed: 4,
  };
  const sorted = downloadTasks.slice().sort((a, b) => {
    const wa = STATUS_ORDER[a.status] ?? 99;
    const wb = STATUS_ORDER[b.status] ?? 99;
    if (wa !== wb) return wa - wb;
    if (wa <= 1) {
      return (a.hongguoInfo?.vid_index || 0) - (b.hongguoInfo?.vid_index || 0) || (a.startTime || 0) - (b.startTime || 0);
    }
    return (b.endTime || b.startTime || 0) - (a.endTime || a.startTime || 0);
  });
  return sorted.map((task) => {
    const { cancelSource, writer, ...serializableTask } = task;
    const info = task.hongguoInfo;
    if (String(info?.series_id).startsWith('xifan:')
      && require('./src/native/xifan').episodeDisplayTitle(info.series_id, info.series_title, info.ep_title) !== info.ep_title) {
      serializableTask.title = `《${info.series_title}》第${String(info.vid_index).padStart(3, '0')}集`;
    }
    if (task.status === 'completed' && !hasCompleteTaskFile(task)) {
      return { ...serializableTask, status: 'failed', progress: 0, qualityNotice: '', error: '本地文件已丢失或路径冲突，请重新下载' };
    }
    return { ...serializableTask, qualityNotice: ['downloading', 'completed'].includes(task.status) ? task.qualityNotice || '' : '' };
  });
});


// ===== 文件清理（删除已下载的本地文件）=====

/** 单任务与单集共用：文件及其临时产物必须归目标记录独占。 */
async function validateNasDeletion(tasks) {
  const expected = tasks.map(task => ({ task, savePath: task.savePath, destination: task.nasDestination, directoryIdentity: task.directoryIdentity }));
  for (const { savePath, destination, directoryIdentity } of expected) {
    if (!destination && directoryIdentity) validateDirectoryIdentity(directoryIdentity, savePath);
    if (!destination) continue;
    const stat = await fsp.lstat(destination.directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.dev !== destination.device) throw new Error('NAS 目录不可用或挂载已变化，已保留文件和任务记录');
    const directory = await checkNasDirectory(destination);
    if (!pathInside(directory, savePath)) throw new Error('NAS 文件已不在登记目录中，已保留文件和任务记录');
  }
  return () => {
    if (expected.some(({ task, savePath, destination, directoryIdentity }) => !downloadTasks.includes(task)
      || task.savePath !== savePath || task.nasDestination !== destination || task.directoryIdentity !== directoryIdentity)) {
      throw new Error('任务保存位置已变化，已保留文件和记录，请重试');
    }
  };
}

async function removeEpisodeFiles(paths, owners, guard) {
  let freed = 0, failed = 0, count = 0, warning, checkState;
  try {
    checkState = guard || snapshotDeletionState(paths);
    const checkCurrent = await validateNasDeletion(owners);
    checkCurrent(); checkState();
  } catch (error) { return { count, freed, failed, warning: error.message }; }
  for (const file of new Set(paths.filter(Boolean))) {
    const family = episodeFilePaths(file);
    if (!ownsEpisodeFiles(file, owners) || family.some(isFileInUse)
      || owners.some(task => mergeTasks.some(merge => String(merge.seriesId) === String(task.hongguoInfo?.series_id) && merge.status === 'running'))) {
      warning = '文件正在使用或登记给其他任务／合并产物，已保留文件和任务记录';
      continue;
    }
    for (const p of family) {
      try {
        checkState(p);
        const st = fs.lstatSync(p, { throwIfNoEntry: false, bigint: true });
        if (st) {
          if (st.isSymbolicLink() || !st.isFile()) throw new Error('文件已变化，未删除');
          fs.unlinkSync(p);
          freed += Number(st.size); count++;
        }
      } catch (_) { failed++; }
    }
  }
  return { count, freed, failed, warning };
}

async function stopTaskAndWait(task) {
  clearSourceRetry(task);
  task.cancelled = true;
  task.cancelSource?.cancel('用户删除任务');
  try { task.nasAbort?.abort(); } catch (_) {}
  task.writer?.destroy();
  task.status = 'stopped';
  downloadQueue = downloadQueue.filter(item => item.id !== task.id);
  const run = downloadRuns.get(task.id);
  if (!run) return true;
  // 网络盘写入、外部探测等阶段无法立即中断；有界等待，超时交给调用方判定「仍在收尾」，
  // 而不是让 delete-task 的 IPC 永久挂起、退出流程被无限拖住。
  let timer;
  const settled = await Promise.race([
    run.then(() => true, () => true),
    new Promise(resolve => { timer = setTimeout(() => resolve(false), 5000); timer.unref?.(); }),
  ]);
  clearTimeout(timer);
  return settled;
}

function isTaskInFlight(task) {
  return task.status === 'pending' || task.status === 'downloading' || runningDownloads.has(task.id);
}

function isFileInUse(file) {
  const key = normalizePathKey(file);
  return castFileRefs.has(file) || localFileReaders.has(file) || runningDownloadPaths.has(key)
    || downloadTasks.some(task => normalizePathKey(task.savePath) === key && isTaskInFlight(task));
}

function removeFinishedRecords(seriesId, saveChanges = false) {
  const ids = downloadTasks.filter(task => (seriesId == null || String(task.hongguoInfo?.series_id) === String(seriesId)) && !isTaskInFlight(task) && task.status === 'completed' && task.savePath && episodeFilePaths(task.savePath).every(file => !fs.lstatSync(file, { throwIfNoEntry: false }))).map(task => task.id);
  if (ids.length || saveChanges) dropTaskRecords(ids);
}

/** 删掉一组任务记录（从内存与队列中移除） */
function dropTaskRecords(ids) {
  const set = new Set(ids.filter(id => !downloadTasks.some(task => task.id === id && isTaskInFlight(task))));
  const previousTasks = downloadTasks, previousQueue = downloadQueue;
  downloadTasks = downloadTasks.filter((t) => !set.has(t.id));
  downloadQueue = downloadQueue.filter((t) => !set.has(t.id));
  try { saveDownloadTasks(); }
  catch (error) { downloadTasks = previousTasks; downloadQueue = previousQueue; throw error; }
  return previousTasks.length - downloadTasks.length;
}

async function deleteTaskRecords(taskIds, options) {
  const deleteFiles = options?.deleteFiles === true;
  let freed = 0, failed = 0, fileCount = 0, count = 0;
  let cancelledRetries = false;
  const removed = [], errors = [], warnings = [];
  for (const id of new Set(taskIds)) {
    const task = downloadTasks.find(item => item.id === id);
    if (!task) continue;
    if (deleteFiles && mergeTasks.some(merge => String(merge.seriesId) === String(task.hongguoInfo?.series_id) && merge.status === 'running')) {
      failed++; errors.push('该剧正在合并，请完成或取消合并后再删除文件'); continue;
    }
    try {
      cancelledRetries = cancelScheduledRetries([task]) || cancelledRetries;
      clearSourceRetry(task);
      // Snapshot directory and final-file identity before the cancellation wait,
      // so a swap during the wait cannot redirect the later deletion.
      const guard = deleteFiles ? snapshotDeletionState([task.savePath]) : null;
      if (isTaskInFlight(task)) {
        await stopTaskAndWait(task);
        if (!downloadTasks.includes(task) || isTaskInFlight(task) || task.cancelled === false || task.retryAt) {
          errors.push('任务状态已变化，已保留文件和记录，请重试'); continue;
        }
      }
      if (deleteFiles) {
        const result = await removeEpisodeFiles([task.savePath], [task], guard);
        freed += result.freed; fileCount += result.count; failed += result.failed;
        if (result.warning) { warnings.push(result.warning); errors.push(result.warning); }
        if (result.failed) { errors.push('部分文件删除失败，对应任务记录已保留'); continue; }
        if (result.warning) continue;
      }
      removed.push(id);
    } catch (error) { errors.push(error.message); }
  }
  try { if (removed.length || cancelledRetries) count = dropTaskRecords(removed); }
  catch (error) { errors.push(`任务记录保存失败，原记录已保留：${error.message}${cancelledRetries ? '；自动重试取消状态未保存' : ''}`); }
  return { success: errors.length === 0, count, fileCount, freed, failed, warning: warnings.length ? [...new Set(warnings)].join('；') : undefined, error: errors.length ? [...new Set(errors)].join('；') : undefined };
}

ipcMain.handle('delete-task', (_event, taskId, options) => {
  if (!downloadTasks.some(task => task.id === taskId)) return { success: false, count: 0, fileCount: 0, freed: 0, failed: 0, error: '任务不存在' };
  return deleteTaskRecords([taskId], options);
});

ipcMain.handle('delete-tasks', (_event, taskIds, options) => {
  if (!Array.isArray(taskIds) || !taskIds.length) return { success: false, count: 0, fileCount: 0, freed: 0, failed: 0, error: '没有要删除的任务' };
  return deleteTaskRecords(taskIds, options);
});

/**
 * 删除某一部剧的全部本地文件（含合并产物），并清理对应任务记录。
 * 剧集档案保留（仍能看到分集、可在线播放），只是变成「未下载」。
 */
async function deleteSeriesFiles(seriesId, options) {
  try {
    const sid = String(seriesId);
    const includeMerged = !(options && options.includeMerged === false);
    if (mergeTasks.some(task => task.seriesId === sid && task.status === 'running')) return { success: false, error: '该剧正在合并，请完成或取消合并后再清理' };
    const entry = seriesRegistry.find(s => String(s.series_id) === sid);
    const title = entry?.series_title || '';
    const files = collectSeriesEpisodeFiles(sid, title);
    if (files.scanFailed) return { success: false, count: 0, freed: 0, failed: files.scanFailed, error: '下载目录不可用或扫描失败，已保留文件和任务记录' };
    const { dir } = files;
    const paths = new Set([...files.episodePaths, ...files.temporaryPaths,
      ...(includeMerged ? [...files.mergedPaths, ...files.concatPaths] : [])]);
    const checkState = snapshotDeletionState([...paths, ...(dir ? [path.join(dir, 'directory-check')] : [])]);
    const checkCurrent = await validateNasDeletion(downloadTasks.filter(task => String(task.hongguoInfo?.series_id) === sid));
    checkCurrent(); checkState();
    const cancelledRetries = cancelScheduledRetries(downloadTasks.filter(task => String(task.hongguoInfo?.series_id) === sid));
    let count = 0, freed = 0, failed = 0;
    for (const file of paths) {
      if (isFileInUse(file)) continue;
      try {
        checkState(file);
        const stat = fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
        if (!stat) continue;
        if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('文件已变化，未删除');
        fs.unlinkSync(file);
        freed += Number(stat.size);
        count++;
      } catch (_) { failed++; }
    }
    // 只移除本剧空目录；未知文件与仍在下载的临时文件会使目录保留。
    try {
      if (dir && fs.existsSync(dir)) {
        checkState(path.join(dir, 'directory-check'));
        if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
      }
    } catch (_) {}
    try { removeFinishedRecords(sid, cancelledRetries); }
    catch (error) { return { success: false, count, freed, failed, error: `文件清理已执行；任务记录保存失败，原记录已保留：${error.message}${cancelledRetries ? '；自动重试取消状态未保存' : ''}` }; }
    return { success: failed === 0, count, freed, failed, error: failed ? '部分文件删除失败，对应记录已保留' : undefined };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

ipcMain.handle('delete-series-files', (_event, seriesId, options) => deleteSeriesFiles(seriesId, options));

/** 删除单集本地文件（看完即删用） */
async function deleteEpisodeFile(seriesId, vidIndex) {
  try {
    const sid = String(seriesId);
    const idx = Number(vidIndex);
    if (!sid || !Number.isSafeInteger(idx) || idx < 1) return { success: false, error: '剧集信息无效', count: 0, freed: 0 };
    const tasks = downloadTasks.filter(task => String(task.hongguoInfo?.series_id) === sid && Number(task.hongguoInfo?.vid_index) === idx);
    if (tasks.some(isTaskInFlight) || mergeTasks.some(task => task.seriesId === sid && task.status === 'running')) return { success: false, error: '该集正在下载或合并，暂不删除', count: 0, freed: 0 };
    const entry = seriesRegistry.find(item => String(item.series_id) === sid);
    const scanned = collectSeriesEpisodeFiles(sid, entry?.series_title || '');
    if (scanned.scanFailed) return { success: false, count: 0, freed: 0, failed: scanned.scanFailed, error: '下载目录不可用或扫描失败，已保留文件和任务记录' };
    const paths = [...tasks.map(task => task.savePath), ...scanned.ordered.filter(episode => episode.vid_index === idx).map(episode => episode.path),
      ...(scanned.dir ? [...scanned.episodeNames].filter(([, index]) => index === idx).map(([name]) => path.join(scanned.dir, name)) : [])];
    const cancelledRetries = cancelScheduledRetries(tasks);
    const result = await removeEpisodeFiles(paths, tasks);
    // A boundary or usage warning means the delete did not complete; records
    // must survive so the episode can be retried later.
    const boundaryFailure = Boolean(result.warning) || result.failed > 0;
    const ids = boundaryFailure ? [] : tasks.filter(task => task.savePath && ownsEpisodeFiles(task.savePath, tasks)
      && episodeFilePaths(task.savePath).every(file => !fs.lstatSync(file, { throwIfNoEntry: false }))).map(task => task.id);
    try { if (ids.length || cancelledRetries) dropTaskRecords(ids); }
    catch (error) { return { ...result, success: false, error: `文件清理已执行；任务记录保存失败，原记录已保留：${error.message}${cancelledRetries ? '；自动重试取消状态未保存' : ''}` }; }
    return { ...result, success: result.failed === 0 && !result.warning,
      error: [result.warning, result.failed ? '文件删除失败，任务记录已保留' : ''].filter(Boolean).join('；') || undefined };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

ipcMain.handle('delete-episode-file', (_event, seriesId, vidIndex) => deleteEpisodeFile(seriesId, vidIndex));

/** 前端先释放看完的媒体；只清本集，不影响预缓存的下一集。 */
ipcMain.handle('cleanup-watched-episode', async (_event, seriesId, vidIndex) => {
  try {
    const sid = String(seriesId), idx = Number(vidIndex);
    if (!sid || !Number.isSafeInteger(idx) || idx < 1) return { success: false, error: '剧集信息无效' };
    if (downloadTasks.some(task => String(task.hongguoInfo?.series_id) === sid && Number(task.hongguoInfo?.vid_index) === idx && task.nasDestination))
      return { success: true, count: 0, freed: 0, skipped: true };
    if (downloadTasks.some(task => String(task.hongguoInfo?.series_id) === sid && Number(task.hongguoInfo?.vid_index) === idx && task.nasWarning))
      return { success: false, error: '本集尚未完成 NAS 整理，本地视频已保留；请再次点击「下载到 NAS」重试' };
    const matches = entry => entry && String(entry.seriesId) === sid && Number(entry.vidIndex) === idx;
    const compatFiles = ['auto', '720p', '1080p'].map(quality => compatPathFor(sid, idx, quality));
    if ([...onlineSessions.values()].some(session => matches(session.entry || session)) || compatFiles.some(file => compatPreparing.has(file))) {
      return { success: false, error: '该集仍在播放或准备，稍后再清理' };
    }
    const result = await deleteEpisodeFile(sid, idx);
    if (!result.success) return result;
    for (const [key, entry] of [...onlineCache]) {
      if (!matches(entry)) continue;
      const bytes = entry.size || 0;
      deleteOnlineCacheEntry(key);
      if (entry.filePath && fs.existsSync(entry.filePath)) { onlineCache.set(key, entry); result.failed++; continue; }
      result.freed += bytes;
      result.count++;
    }
    for (const file of compatFiles) {
      if (isFileInUse(file)) { result.failed++; continue; }
      try {
        if (fs.existsSync(file)) { const size = fs.statSync(file).size; fs.unlinkSync(file); result.freed += size; result.count++; }
      } catch (_) { result.failed++; }
    }
    result.success = !result.failed;
    if (!result.success) result.error = '部分缓存清理失败，请稍后重试';
    return result;
  } catch (error) { return { success: false, error: error.message }; }
});

/** 各处磁盘占用统计（用于展示「可释放多少」） */
/** 统计与删除共用同一目标集合：包括已移除档案和只有下载任务的剧。 */
function deletionTargets() {
  const targets = new Map();
  for (const series of seriesRegistry) {
    const id = String(series?.series_id || '').trim();
    if (id) targets.set(id, series.series_title || '');
  }
  for (const task of downloadTasks) {
    const info = task?.hongguoInfo;
    const id = String(info?.series_id || '').trim();
    if (!id) continue;
    if (!targets.has(id)) targets.set(id, info.series_title || '');
  }
  return [...targets].map(([series_id, series_title]) => ({ series_id, series_title }));
}

ipcMain.handle('get-storage-usage', async () => {
  try {
    const series = [];
    let totalBytes = 0;
    let totalFiles = 0;
    for (const target of deletionTargets()) {
      const entry = seriesRegistry.find(item => String(item.series_id) === target.series_id);
      const owned = collectSeriesEpisodeFiles(target.series_id, target.series_title || entry?.series_title || '');
      const merging = mergeTasks.some(task => String(task.seriesId) === String(target.series_id) && task.status === 'running');
      const paths = merging ? [] : new Set([...owned.episodePaths, ...owned.temporaryPaths, ...owned.mergedPaths, ...owned.concatPaths]);
      let bytes = 0, files = 0, merged = 0;
      for (const file of paths) {
        if (isFileInUse(file)) continue;
        try {
          const stat = fs.statSync(file);
          if (!stat.isFile()) continue;
          bytes += stat.size; files++;
          if (owned.mergedPaths.has(file)) merged++;
        } catch (_) {}
      }
      totalBytes += bytes;
      totalFiles += files;
      series.push({
        series_id: target.series_id,
        series_title: target.series_title || entry?.series_title || '',
        total: (entry?.episodes || []).length,
        files,
        bytes,
        merged,
      });
    }
    series.sort((a, b) => b.bytes - a.bytes);
    return { success: true, totalBytes, totalFiles, series };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

/** 删除所有已下载的本地文件（剧集档案保留，之后仍可在线看） */
ipcMain.handle('delete-all-downloaded', async () => {
  try {
    let freed = 0, count = 0, failed = 0, skipped = 0;
    const errors = [];
    const targets = deletionTargets();
    for (const { series_id: sid } of targets) {
      if (mergeTasks.some(task => String(task.seriesId) === String(sid) && task.status === 'running')) { skipped++; continue; }
      const result = await deleteSeriesFiles(sid);
      if (result.error) errors.push(result.error);
      count += result.count || 0;
      freed += result.freed || 0;
      failed += result.failed ?? (result.success ? 0 : 1);
    }
    return { success: failed === 0 && errors.length === 0, count, freed, failed, skipped, warning: skipped ? `${skipped} 部剧正在合并，已跳过` : undefined, error: (failed || errors.length) ? [...new Set(errors)].join('；') || '部分文件删除失败，对应记录已保留' : undefined };
  } catch (error) {
    return { success: false, error: error.message };
  }
});


ipcMain.handle('stop-download', async (event, taskId) => {
  const task = downloadTasks.find((t) => t.id === taskId);
  if (!task) return { success: false, error: '任务不存在' };

  const snapshot = snapshotQueueTasks([task]);
  task.cancelled = true;
  delete task.retryAt; delete task.sourceRetries;
  task.status = 'stopped';
  task.error = '';
  task.endTime = Date.now();
  downloadQueue = downloadQueue.filter(item => item.id !== task.id);
  try { saveDownloadTasks(); }
  catch (error) { restoreQueueTasks(snapshot); throw error; }
  clearSourceRetry(task);
  if (task.cancelSource) { try { task.cancelSource.cancel('用户停止下载'); } catch (_) {} }
  try { task.nasAbort?.abort(); } catch (_) {}
  if (task.writer) { try { task.writer.destroy(); } catch (_) {} }
  // cancel/destroy only signal the running promise. Keep both handles until
  // executeDownload's finally block so a late NAS/write phase remains
  // cancellable and cannot outlive the task invisibly.
  sendToRenderer('download-stopped', { id: taskId, path: task.savePath });
  return { success: true };
});

ipcMain.handle('retry-task', async (event, taskId) => {
  const task = downloadTasks.find((t) => t.id === taskId);
  if (!task) return { success: false, error: '任务不存在' };
  if (!['failed', 'stopped'].includes(task.status) && !(task.status === 'completed' && !hasCompleteTaskFile(task))) return { success: false, error: '任务仍在进行中或已完成' };

  const snapshot = snapshotQueueTasks([task]);
  clearSourceRetry(task);
  repairTaskDestination(task);

  task.status = 'pending';
  task.progress = 0;
  task.receivedBytes = 0;
  task.totalBytes = 0;
  task.cancelled = false;
  delete task.error;
  delete task.cancelSource;
  delete task.writer;

  if (!downloadQueue.some((t) => t.id === taskId)) downloadQueue.push(task);
  try { saveDownloadTasks(); }
  catch (error) { restoreQueueTasks(snapshot); return { success: false, error: error.message }; }
  processDownloadQueue();
  return { success: true };
});

ipcMain.handle('retry-tasks', async (event, taskIds) => {
  if (!Array.isArray(taskIds) || taskIds.length === 0) return { success: false, error: '没有要重试的任务' };
  let count = 0;
  const changed = [];
  // 去重：重复 id 会让 count 虚高，并在失败回滚时对同一任务重复 restore。
  for (const taskId of new Set(taskIds)) {
    const task = downloadTasks.find((t) => t.id === taskId);
    if (task && (task.status === 'failed' || task.status === 'stopped' || (task.status === 'completed' && !hasCompleteTaskFile(task)))) changed.push(task);
  }
  const snapshot = snapshotQueueTasks(changed);
  for (const task of changed) {
    const taskId = task.id;
    clearSourceRetry(task);
    repairTaskDestination(task);
    task.status = 'pending';
    task.progress = 0;
    task.receivedBytes = 0;
    task.totalBytes = 0;
    task.cancelled = false;
    delete task.error;
    delete task.cancelSource;
    delete task.writer;
    if (!downloadQueue.some((t) => t.id === taskId)) downloadQueue.push(task);
    count++;
  }
  if (count > 0) {
    try { saveDownloadTasks(); }
    catch (error) { restoreQueueTasks(snapshot); return { success: false, error: error.message, count: 0 }; }
    processDownloadQueue();
  }
  return { success: true, count };
});

// ===== IPC：一键启动 / 一键暂停 =====
ipcMain.handle('pause-all', async () => ({ success: true, count: pauseAllTasks() }));

ipcMain.handle('resume-all', async () => {
  try { return { success: true, count: resumeAllTasks() }; }
  catch (error) { return { success: false, count: 0, error: error.message }; }
});

// 队列实时状态（供界面显示「进行中 x/并发上限」）
ipcMain.handle('get-queue-status', async () => summarizeDownloadQueue({
  tasks: downloadTasks,
  queue: downloadQueue,
  active: activeDownloads,
  maxConcurrent: MAX_CONCURRENT_DOWNLOADS,
}));

ipcMain.handle('open-folder', async (event, taskId) => {
  const task = downloadTasks.find((t) => t.id === taskId);
  if (!task) return { success: false, error: '任务不存在' };

  const nasDirectory = task.nasDestination?.directory || task.nasTargets?.at(-1)?.directory;
  if (nasDirectory) {
    if (!fs.existsSync(nasDirectory)) return { success: false, error: 'NAS 保存目录不可用，请重新挂载后再打开' };
    const error = await shell.openPath(nasDirectory);
    return error ? { success: false, error } : { success: true };
  }

  if (task.customDir && fs.existsSync(task.customDir)) {
    await shell.openPath(task.customDir);
    return { success: true };
  }
  if (task.savePath && fs.existsSync(task.savePath)) {
    const isDir = fs.statSync(task.savePath).isDirectory();
    if (isDir) {
      await shell.openPath(task.savePath);
    } else {
      shell.showItemInFolder(task.savePath);
    }
    return { success: true };
  }
  if (task.savePath) {
    const parentDir = path.dirname(task.savePath);
    if (fs.existsSync(parentDir)) {
      await shell.openPath(parentDir);
      return { success: true };
    }
  }
  return { success: false, error: '文件夹不存在' };
});

// ===== 应用更新：固定官方源，下载和重启均由用户确认 =====
let updateRequest = null;
let latestAppRelease = null;
const LATEST_RELEASE_URL = 'https://github.com/yuchen0x1/HongGuo-PC/releases/latest';
function appUpdateSupport() {
  let reason = '';
  if (IS_PREVIEW || !app.isPackaged) reason = '开发或预览版本不支持应用内安装，请使用正式安装版。';
  else if (process.platform === 'win32' && (portableConfig.mode === 'portable' || portableConfig.portableDir
    || process.env.PORTABLE_EXECUTABLE_FILE || process.env.PORTABLE_EXECUTABLE_DIR)) reason = '便携版需手动更新。请先退出旧程序，再运行发布页中的 setup 安装包；安装版支持后续应用内更新。';
  else if (process.platform !== 'win32' || process.arch !== 'x64') reason = '当前发行版仅支持 Windows x64 应用内更新，请前往发布页手动更新。';
  return { supported: !reason, reason };
}
function appUpdateState() {
  return appUpdateInstaller?.getState() || { ...appUpdateSupport(), status: 'idle', version: null, percent: 0, error: '', downloaded: false };
}
async function prepareUpdateInstall() {
  if (pendingUpdateOperations || maintenanceOps.size || settingsSaving || compatClearing || mergeTempCleanup) {
    throw Object.assign(new Error('正在处理任务或保存设置，请稍后再安装更新。'), { code: 'UPDATE_PREPARE_BUSY' });
  }
  if (downloadRuns.size || downloadQueue.length || sourceRetryTimers.size) {
    throw Object.assign(new Error('还有下载或等待重试的任务，请先在下载管理中暂停全部任务，再安装更新。'), { code: 'UPDATE_PREPARE_BUSY' });
  }
  if (mergeTasks.some(task => task.status === 'running') || compatPreparing.size || onlinePreparing.size || onlineWork.size) {
    throw Object.assign(new Error('正在合并或准备视频，请等待完成或取消后再安装更新。'), { code: 'UPDATE_PREPARE_BUSY' });
  }
  if (storageError) throw Object.assign(new Error('本地数据保存异常，请先处理保存问题，再安装更新。'), { code: 'UPDATE_PREPARE_BUSY' });
  isQuitting = true;
}
function finishUpdateInstallExit() {
  // BaseUpdater emits this through Electron's native autoUpdater immediately
  // after NSIS starts and immediately before app.quit(). Mark the quit so tray
  // close interception and ordinary cleanup blockers cannot keep the old
  // process alive, then release every UI owner before the executable is replaced.
  updateInstallPreparing = true;
  quitReady = true;
  isQuitting = true;
  destroyTray();
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.destroy();
  }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
  mainWindow = null;
}
function getAppUpdateInstaller() {
  if (!appUpdateInstaller) {
    appUpdater = require('electron-updater').autoUpdater;
    appUpdater.on('login', (authInfo, callback) => {
      if (matchesProxyAuth(authInfo)) callback(activeProxyAuth.username, activeProxyAuth.password);
      else callback();
    });
    appUpdateInstaller = require('./src/native/app-update-installer').createUpdateInstaller({
      updater: appUpdater,
      currentVersion: APP_VERSION,
      isEnabled: () => !IS_PREVIEW && getCurrentSettings().app_updates_enabled !== false,
      // An explicit "force direct" setting must never be silently bypassed by GH-Proxy.
      allowProxy: () => !(getCurrentSettings().proxy_enabled === true && getCurrentSettings().proxy_mode === 'direct'),
      installBlocker: () => {
        if (pendingUpdateOperations || maintenanceOps.size || settingsSaving || compatClearing || mergeTempCleanup) return '正在处理任务或保存设置，请稍后再安装更新。';
        if (downloadRuns.size || downloadQueue.length || sourceRetryTimers.size) return '还有下载或等待重试的任务，请先在下载管理中暂停全部任务，再安装更新。';
        if (mergeTasks.some(task => task.status === 'running') || compatPreparing.size || onlinePreparing.size || onlineWork.size) return '正在合并或准备视频，请等待完成或取消后再安装更新。';
        if (storageError) return '本地数据保存异常，请先处理保存问题，再安装更新。';
        return '';
      },
      prepareForInstall: prepareUpdateInstall,
      emit: state => sendToRenderer('app-update-state', state),
    });
  }
  return appUpdateInstaller;
}
ipcMain.handle('get-app-update-state', () => appUpdateState());
ipcMain.handle('download-app-update', async () => {
  const support = appUpdateSupport();
  if (!support.supported) return { success: false, error: support.reason, state: appUpdateState() };
  if (!latestAppRelease || getCurrentSettings().app_updates_enabled === false) return { success: false, error: '更新信息已失效，请重新检查更新。', state: appUpdateState() };
  try {
    const request = updateDownloadGeneration;
    const installer = getAppUpdateInstaller();
    if (!['checking', 'downloading', 'downloaded', 'installing'].includes(installer.getState().status)) {
      await applyProxyToSession(desiredProxyConfig || resolveProxyConfig(getCurrentSettings()), [appUpdater.netSession]);
    }
    if (request !== updateDownloadGeneration) return { success: false, error: '更新已取消。', state: installer.getState() };
    return await installer.download(latestAppRelease);
  } catch (_) {
    return { success: false, error: '无法准备应用内更新，请重试或前往发布页下载安装。', state: appUpdateState() };
  }
});
ipcMain.handle('cancel-app-update', () => {
  if (appUpdateInstaller?.getState().status === 'installing') return { success: false, error: '正在安装更新，无法取消。', state: appUpdateState() };
  updateDownloadGeneration++;
  if (!appUpdateInstaller) return { success: true, state: appUpdateState() };
  return appUpdateInstaller.cancel();
});
ipcMain.handle('install-app-update', () => {
  if (!appUpdateInstaller) return { success: false, error: '请先完成更新下载。', state: appUpdateState() };
  return appUpdateInstaller.install();
});
ipcMain.handle('check-app-update', async event => {
  if (proxyStartupFallback) return { enabled: false, release: null, error: '请先修复或明确关闭代理。' };
  if (IS_PREVIEW || !mainWindow || event.sender !== mainWindow.webContents) return { enabled: false, release: null };
  if (getCurrentSettings().app_updates_enabled === false) {
    latestAppRelease = null;
    return { enabled: false, release: null };
  }
  if (!updateRequest) {
    updateRequest = axios.get('https://api.github.com/repos/yuchen0x1/HongGuo-PC/releases/latest', {
      timeout: 10000, maxRedirects: 0, maxContentLength: 1024 * 1024,
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Hongguo-Drama-Update-Check' },
    }).catch(() => axios.get(LATEST_RELEASE_URL, {
      timeout: 10000, maxRedirects: 0, maxContentLength: 1024 * 1024,
      headers: { Accept: 'application/json', 'User-Agent': 'Hongguo-Drama-Update-Check' },
      validateStatus: status => status === 200 || status === 302,
    }).then(response => {
      if (response.status !== 302) return response;
      const tag = /^https:\/\/github\.com\/yuchen0x1\/HongGuo-PC\/releases\/tag\/(v?\d+\.\d+(?:\.\d+)?)$/.exec(response.headers.location || '');
      if (!tag) throw new Error('Unexpected update redirect');
      return { data: { tag_name: tag[1] } };
    })).then(response => ({ release: availableRelease(response.data, APP_VERSION), error: '' }))
      .catch(() => ({ release: null, error: '暂时无法检查更新，请检查网络后重试。' }))
      .finally(() => { updateRequest = null; });
  }
  const result = await updateRequest;
  const enabled = getCurrentSettings().app_updates_enabled !== false;
  latestAppRelease = enabled ? result.release : null;
  return { enabled, currentVersion: APP_VERSION.replace(/\.0$/, ''), release: latestAppRelease, error: enabled ? result.error : '' };
});
ipcMain.handle('open-app-update', async event => {
  if (IS_PREVIEW || !mainWindow || event.sender !== mainWindow.webContents || getCurrentSettings().app_updates_enabled === false) {
    return { success: false, error: '更新提醒已关闭，请在设置中重新开启。' };
  }
  try { await shell.openExternal(LATEST_RELEASE_URL); return { success: true }; }
  catch { return { success: false, error: '无法打开发布页，请稍后重试。' }; }
});

// 「更新日志」页：读取本仓库最近几个正式版的发行说明，供界面展示每个版本更新了什么。
// GitHub 匿名 API 配额有限，读取服务内置 TTL 缓存、ETag 条件请求与缓存回退（见 src/native/release-notes.js）。
const fetchReleaseNotes = createReleaseNotesService({
  request: config => axios.get(config.url, config),
  cacheFile: () => path.join(app.getPath('userData'), 'release-notes-cache.json'),
});
ipcMain.handle('get-release-notes', async event => {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
    return { success: false, error: 'Window unavailable' };
  }
  return fetchReleaseNotes();
});

// ===== 应用信息 =====
ipcMain.handle('get-public-details', async (event, seriesId, vid) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return { success: false, error: 'Window unavailable' };
  return fetchPublicDetails(seriesId, vid);
});
ipcMain.handle('get-episode-comments', async (event, options) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return { success: false, error: 'Window unavailable' };
  return fetchEpisodeComments(options);
});

ipcMain.handle('get-episode-danmaku', async (_event, options) => {
  if (!options || typeof options !== 'object' || Array.isArray(options)) return fetchDanmaku(null);
  const { seriesId, vid, fresh, limit } = options;
  return fetchDanmaku({ seriesId, vid, fresh, limit });
});

ipcMain.handle('get-app-info', async () => ({
  version: APP_VERSION,
  brand: APP_TITLE,
  appName: APP_TITLE,
  platform: process.platform,
  preview: IS_PREVIEW,
  dataDir: app.getPath('userData'),
  configMode: portableConfig.mode,
  configNote: portableConfig.reason || '',
}));

// ===== 自定义标题栏的窗口控制（Windows 无边框窗口） =====
function withMainWindow(run) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  run(mainWindow);
  return true;
}
ipcMain.handle('window-is-maximized', () => (!mainWindow || mainWindow.isDestroyed() ? false : mainWindow.isMaximized()));
ipcMain.handle('window-minimize', () => withMainWindow(win => win.minimize()));
ipcMain.handle('window-toggle-maximize', () => withMainWindow(win => {
  if (win.isFullScreen()) return;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
}));
ipcMain.handle('window-close', () => withMainWindow(win => win.close()));

// 打开外部链接（保留给需要时调用）
ipcMain.handle('open-external-url', async (event, url) => {
  if (!url) return { success: false, error: '缺少链接' };
  try {
    const target = parseExternalUrl(url);
    if (!target) {
      return { success: false, error: '仅支持打开网页链接' };
    }
    await shell.openExternal(target.href);
    return { success: true };
  } catch (err) {
    console.error('[Shell] 打开链接失败:', err.message);
    return { success: false, error: err.message };
  }
});

let windowLayout = 'landscape';
let landscapeBounds = null;
let layoutChanging = false;
const stealth = createStealthController({ screen, BaseWindow, View, getWindow: () => mainWindow });
const bossKey = createBossKeyController({ globalShortcut, getWindows: () => BaseWindow.getAllWindows(), getMainWindow: () => mainWindow, store,
  dock: process.platform === 'darwin' ? app.dock : undefined });
ipcMain.handle('get-boss-key-state', () => bossKey.getState());
ipcMain.handle('set-boss-key', (_event, value) => {
  const result = settingsSaveQueue.then(() => ({ success: true, ...bossKey.set(value) }))
    .catch(error => ({ success: false, error: error.message }));
  settingsSaveQueue = result.then(() => {});
  return result;
});
app.on('will-quit', () => { destroyTray(); bossKey.dispose(); });
function syncMainWindowScale() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const scale = getWindowScale(getCurrentSettings().ui_zoom);
  mainWindow.webContents.setZoomFactor(scale);
}
function changeMainWindowZoom(direction) {
  if (!mainWindow || mainWindow.isDestroyed()) return { success: false, error: '主窗口不可用' };
  try {
    saveWindowZoom(store, direction);
    syncMainWindowScale();
    const zoom = getWindowScale(getCurrentSettings().ui_zoom);
    sendToRenderer('interface-zoom-changed', zoom);
    return { success: true, zoom };
  } catch (_) {
    const error = '界面大小保存失败，请检查磁盘空间或目录权限后重试。';
    sendToRenderer('storage-error', { error });
    return { success: false, error };
  }
}
ipcMain.handle('change-window-zoom', (_event, direction) => changeMainWindowZoom(direction));
ipcMain.handle('set-stealth-mode', async (event, enabled) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || typeof enabled !== 'boolean') return { success: false, error: '无法切换小窗' };
  if (enabled && (mainWindow.isFullScreen() || layoutChanging)) return { success: false, error: '请先退出全屏，再开启隐身小窗' };
  try {
    episodePanel.close();
    stealth.setEnabled(enabled);
    syncMainWindowScale();
    return { success: true };
  } catch (error) { return { success: false, error: error.message }; }
});
const episodePanel = createEpisodePanelController({ ipcMain, screen, getMainWindow: () => mainWindow, getLayout: () => windowLayout });
ipcMain.handle('get-window-layout', () => windowLayout);
ipcMain.handle('set-window-layout', async (event, mode) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || !['portrait', 'landscape'].includes(mode)) {
    return { success: false, error: '无法切换窗口布局' };
  }
  if (stealth.enabled) return { success: false, error: '请先退出隐身小窗' };
  if (layoutChanging) return { success: false, error: '窗口正在切换，请稍后重试' };
  if (mode === windowLayout) return { success: true, mode };
  layoutChanging = true;
  try {
    const win = mainWindow;
    if (mode === 'portrait') landscapeBounds = win.getNormalBounds();
    if (win.isFullScreen()) {
      await new Promise((resolve, reject) => {
        const done = () => { clearTimeout(timer); resolve(); };
        const timer = setTimeout(() => { win.removeListener('leave-full-screen', done); reject(new Error('请先退出全屏后再切换')); }, 3000);
        win.once('leave-full-screen', done);
        win.setFullScreen(false);
      });
    }
    if (win.isMaximized()) win.unmaximize();
    if (mode === 'landscape') episodePanel.close();
    const current = win.getBounds();
    const area = screen.getDisplayMatching(current).workArea;
    const bounds = fitWindowBounds(mode, current, area, landscapeBounds);
    win.setMinimumSize(Math.min(mode === 'portrait' ? 420 : 900, bounds.width), Math.min(560, bounds.height));
    win.setBounds(bounds);
    windowLayout = mode;
    syncMainWindowScale();
    return { success: true, mode };
  } catch (error) {
    return { success: false, error: error.message };
  } finally { layoutChanging = false; }
});

// ===== 系统托盘：关闭按钮收进托盘后台继续运行，不直接退出 =====
// 设置项 close_to_tray 默认开启；关闭时用户从托盘右键「退出应用」才真正退出。
function closeToTrayEnabled() {
  return getCurrentSettings().close_to_tray !== false;
}

// 托盘点击、通知点击、二次启动都走这里：恢复老板键/隐身小窗，还原并聚焦主窗口。
function revealMainWindow() {
  if (bossKey.hidden && bossKey.restore()) return;
  stealth.setEnabled(false);
  syncMainWindowScale();
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function hideMainWindowToTray() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.hide();
  if (tray && process.platform === 'win32' && !trayBalloonShown) {
    trayBalloonShown = true;
    try {
      tray.displayBalloon({ title: APP_TITLE,
        content: '已缩小到系统托盘，程序仍在后台运行。点击托盘图标可重新打开，右键可退出应用。' });
    } catch (_) { /* 气泡提示可选，失败不影响隐藏 */ }
  }
}

function destroyTray() {
  if (!tray) return;
  try { tray.destroy(); } catch (_) { /* 退出阶段忽略销毁异常 */ }
  tray = null;
}

function createTray() {
  if (tray || process.platform === 'darwin') return;
  // 图标缺失或 Tray 不可用时只降级为无托盘（用户仍可用任务栏/二次启动唤回），不影响启动。
  try {
    const icoPath = path.join(__dirname, 'build', 'icon.ico');
    const pngPath = path.join(__dirname, 'build', 'icon.png');
    let image = nativeImage.createEmpty();
    if (fs.existsSync(icoPath)) image = nativeImage.createFromPath(icoPath);
    if (image.isEmpty() && fs.existsSync(pngPath)) image = nativeImage.createFromPath(pngPath);
    tray = new Tray(image);
  } catch (error) { console.warn('[Tray] 托盘图标创建失败:', error.message); tray = null; return; }
  tray.setToolTip(APP_TITLE);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示主窗口', click: () => revealMainWindow() },
    { type: 'separator' },
    { label: '退出应用', click: () => { isQuitting = true; app.quit(); } },
  ]));
  tray.on('click', () => revealMainWindow());
  tray.on('double-click', () => revealMainWindow());
}

// ===== 窗口创建 =====
function createWindow() {
  windowLayout = 'landscape';
  landscapeBounds = null;
  const options = {
    width: 1100,
    height: 750,
    minWidth: 900,
    minHeight: 620,
    ...(process.platform === 'darwin' ? restoreMainWindowBounds(store, screen) : {}),
    title: APP_TITLE,
    ...(process.platform === 'darwin' ? {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 20, y: 18 },
    } : {
      // Windows 用无边框窗口 + 渲染端自定义标题栏；缩放/拖动/最大化由渲染端配合完成。
      frame: false,
      ...(fs.existsSync(path.join(__dirname, 'build', 'icon.ico')) ? { icon: path.join(__dirname, 'build', 'icon.ico') } : {}),
    }),
    autoHideMenuBar: true,
    backgroundColor: '#f5f6fa',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      zoomMode: 'isolated',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
  mainWindow = process.platform === 'darwin' ? new BaseWindow(options) : new BrowserWindow(options);
  if (process.platform === 'darwin') {
    // Own the live view so stealth can move it to a panel without recreating the player.
    const root = mainWindow.contentView;
    const view = new WebContentsView({ webPreferences: options.webPreferences });
    mainWindow.webContents = view.webContents;
    root.addChildView(view);
    const resizeView = () => {
      const { width, height } = root.getBounds();
      view.setBounds({ x: 0, y: 0, width, height });
    };
    root.on('bounds-changed', resizeView);
    resizeView();
  }
  const contents = mainWindow.webContents;

  mainWindow.setMenuBarVisibility(false);
  const sendWindowState = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      sendToRenderer('window-maximize-changed', mainWindow.isMaximized());
      sendToRenderer('window-fullscreen-changed', mainWindow.isFullScreen());
    }
  };
  mainWindow.on('maximize', sendWindowState);
  mainWindow.on('unmaximize', sendWindowState);
  mainWindow.on('enter-full-screen', sendWindowState);
  mainWindow.on('leave-full-screen', sendWindowState);
  mainWindow.on('restore', sendWindowState);
  mainWindow.on('resize', syncMainWindowScale);
  mainWindow.on('enter-full-screen', syncMainWindowScale);
  mainWindow.on('leave-full-screen', syncMainWindowScale);
  mainWindow.webContents.on('did-finish-load', syncMainWindowScale);
  mainWindow.webContents.on('zoom-changed', (_event, direction) => changeMainWindowZoom(direction));
  syncMainWindowScale();
  rendererSecurity.protectWindow(mainWindow);
  attachFloatingPlayerWindow(mainWindow, {
    BrowserWindow,
    isTrustedUrl: rendererSecurity.isTrustedUrl,
    store,
    screen,
  });
  episodePanel.attach(mainWindow);
  if (process.platform === 'darwin') rememberMainWindowBounds(mainWindow, {
    store, screen, isNormal: () => !stealth.enabled && windowLayout === 'landscape' && !layoutChanging,
  });
  mainWindow.webContents.once('did-finish-load', () => {
    if (storageError) sendToRenderer('storage-error', storageError);
  });

  // 开发模式加载 vite dev server，生产模式加载打包产物
  const page = process.platform === 'darwin' ? mainWindow.webContents : mainWindow;
  if (devServerUrl) {
    page.loadURL(devServerUrl);
  } else {
    page.loadFile(path.join(__dirname, 'dist-react', 'index.html'));
  }

  mainWindow.on('close', event => {
    const action = resolveCloseAction({ platform: process.platform, quitReady, isQuitting, closeToTray: closeToTrayEnabled() });
    if (action === 'destroy') return;
    event.preventDefault();
    if (action === 'hide') hideMainWindowToTray();
    else app.quit();
  });
  // 渲染进程崩溃 / 被强制重载时不会发出 release-online-play：
  // 在线会话持有整集 buffer（上限 300MB）和 %TEMP%/hongguo-online-* 目录，
  // 必须由主进程兜底回收，否则每次崩溃都会线性泄漏内存与临时文件。
  contents.on('render-process-gone', () => {
    console.warn('[Renderer] 渲染进程已退出，回收播放资源');
    releaseRendererPlaybackResources();
  });
  contents.on('destroyed', () => releaseRendererPlaybackResources());

  mainWindow.on('closed', () => {
    stealth.dispose();
    if (process.platform === 'darwin' && !contents.isDestroyed()) contents.destroy();
    releaseRendererPlaybackResources();
    mainWindow = null;
  });
}

/** 释放与渲染进程生命周期绑定的播放资源（在线会话、临时目录、本地协议登记、兼容转码）。 */
function releaseRendererPlaybackResources() {
  mediaAccess.clear();
  clearOnlineCache();
  for (const job of compatPreparing.values()) { job.cancelled = true; job.controller.abort(); }
}

// ===== 应用生命周期 =====
// Remote pages get no permissions; the trusted player keeps fullscreen and clipboard controls.
app.on('web-contents-created', (_event, contents) => {
  const allowed = (webContents, permission, details) => ['fullscreen', 'clipboard-read', 'clipboard-sanitized-write'].includes(permission)
    && details?.isMainFrame === true && rendererSecurity.isTrustedUrl(details.requestingUrl)
    && rendererSecurity.isTrustedSender({ sender: webContents, senderFrame: webContents?.mainFrame }, mainWindow);
  contents.session.setPermissionRequestHandler((webContents, permission, callback, details) => callback(allowed(webContents, permission, details)));
  contents.session.setPermissionCheckHandler((webContents, permission, _origin, details) => allowed(webContents, permission, details));
});

if (hasSingleInstanceLock) app.whenReady().then(async () => {
  let startupStage = '读取本地数据';
  try {
    const dataFile = path.join(app.getPath('userData'), 'data.json');
    store.init(dataFile, { safeStorage });
    if (gpuLaunch.auto) {
      try {
        const saved = store.getSettings() || {};
        store.saveSettings({ ...saved, gpu_safe_mode: true, gpu_safe_mode_auto: true });
        console.log('[GPU] 检测到近期显卡驱动异常，已保存并启用 GPU 安全模式');
      } catch (error) {
        console.warn('[GPU] 无法保存自动安全模式设置:', error.message);
      }
    }
    setDeviceIdentityFile(path.join(app.getPath('userData'), 'danmaku-client.json'));
    loadDownloadTasks();
    loadSeriesRegistry();
    try { rebuildSeriesRegistryFromTasks(); } catch (_) { /* storage-error reports the failed write when the window opens. */ }
    // 外置盘或网络盘可能阻塞同步扫描；分集访问按需查找，下载管理保留手动补登记。
    loadMergeTasks();
    getCompatDir();
    registerStreamProtocol();
    registerLocalProtocol();
    const settings = getCurrentSettings();

    bossKey.start();

    // 代理必须在创建窗口、发起任何请求之前生效
    startupStage = '初始化网络';
    const proxyStartup = await applyProxyForStartup(settings);
    proxyStartupFallback = proxyStartup.fallback;
    if (proxyStartup.fallback) console.warn('[Proxy] 启动代理不可用，已临时直连:', proxyStartup.reason);
    else {
      // 启动后自动接着跑「等待中」的任务（上次未下完的队列），无需手动点启动
      // Automatic source retries scheduled before the app closed continue on the same schedule.
      for (const task of downloadTasks) if (task.status === 'failed' && task.retryAt) armSourceRetry(task);
      const resumed = enqueuePendingTasks();
      if (resumed > 0) {
        console.log(`[Queue] 启动自动续跑 ${resumed} 个等待中任务，并发 ${MAX_CONCURRENT_DOWNLOADS}`);
        pumpQueue();
      }
    }

    app.on('activate', () => revealMainWindow());

    if (process.platform === 'darwin') {
      app.setAboutPanelOptions?.({ applicationVersion: APP_VERSION.replace(/^(\d+\.\d+)\.0$/, '$1'), version: '' });
      Menu.setApplicationMenu(Menu.buildFromTemplate([
        { label: APP_TITLE, submenu: [
          { role: 'about', label: `关于${APP_TITLE}` },
          { type: 'separator' },
          { role: 'services', label: '服务' },
          { type: 'separator' },
          { role: 'hide', label: '隐藏' },
          { role: 'hideOthers', label: '隐藏其他应用' },
          { role: 'unhide', label: '显示全部' },
          { type: 'separator' },
          { role: 'quit', label: '退出' },
        ] },
        { label: '编辑', submenu: [
          { role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' },
          { type: 'separator' },
          { role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' },
          { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' },
        ] },
        { label: '视图', submenu: [
          { label: '实际大小', accelerator: 'CmdOrCtrl+0', click: () => changeMainWindowZoom('reset') },
          { label: '放大', accelerator: 'CmdOrCtrl+Plus', click: () => changeMainWindowZoom('in') },
          { label: '缩小', accelerator: 'CmdOrCtrl+-', click: () => changeMainWindowZoom('out') },
          { type: 'separator' }, { role: 'togglefullscreen', label: '全屏' },
        ] },
        { label: '窗口', submenu: [
          { role: 'minimize', label: '最小化' }, { role: 'close', label: '关闭窗口' },
          { type: 'separator' },
          { label: '回到主窗口', accelerator: 'CmdOrCtrl+1', click: () => app.emit('activate') },
          { label: '退出隐身小窗', click: () => { stealth.setEnabled(false); syncMainWindowScale(); } },
        ] },
      ]));
    }
    // Warm the official-host trusted DNS cache before the first catalog card request.
    // This is best-effort and must never block startup or a user action.
    if (!proxyStartupFallback && resolveProxyConfig(getCurrentSettings()).mode === 'direct') {
      try { require('./src/native/web-media-guard').warmOfficialDns?.(); } catch (_) {}
    }
    startupStage = '创建主窗口';
    createWindow();
    createTray();
    if (proxyStartup.fallback) {
      // 只停自动任务；窗口仍打开，用户可在设置中修复代理或明确关闭代理。
      setTimeout(() => {
        try {
          dialog.showMessageBox(mainWindow, {
            type: 'warning',
            title: `${APP_TITLE} 网络代理`,
            message: '上次保存的代理配置无法生效，已临时使用直连启动。',
            detail: `自动续下载、追剧刷新和浏览页自动请求已暂停，避免绕过你设置的代理。${proxyStartup.fallbackError ? `\n临时直连也失败：${proxyStartup.fallbackError}` : ''}\n请在设置中修复代理，或明确关闭代理后保存。`,
            buttons: ['知道了'],
            noLink: true,
          }).catch(() => {});
        } catch (_) { /* 无窗口环境忽略 */ }
      }, 500);
    } else {
      setTimeout(() => { void refreshWatchHistory(); }, 10000).unref();
      setInterval(() => { void refreshWatchHistory(); }, 15 * 60 * 1000).unref();
    }
  } catch (_) {
    console.error(`[Startup] ${startupStage}失败`);
    try {
      dialog.showErrorBox(`${APP_TITLE}启动失败`, `未能完成${startupStage}。请退出后重试；若仍失败，请将此提示反馈给开发者。已有资料不会被清空。`);
    } finally { app.quit(); }
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Single owner of the native "about to quit for update" signal. Electron's
// autoUpdater fires this right before app.quit() during NSIS install, so tray
// close interception and ordinary cleanup blockers are released here.
electronAutoUpdater?.on?.('before-quit-for-update', finishUpdateInstallExit);

app.on('before-quit', event => {
  casting.close();
  if (updateInstallPreparing) {
    quitReady = true;
    return;
  }
  if (quitCleanup) { event.preventDefault(); return; }
  const jobs = [...compatPreparing.values()];
  const onlineJobs = [...onlineWork, ...onlinePreparing.values()];
  const pending = [...jobs.map(job => job.promise), ...onlineJobs.map(job => job.promise), ...mergeRuns.values(), ...downloadRuns.values(),
    ...maintenanceOps, ...(settingsSaving ? [settingsSaveQueue] : [])];
  if (compatClearing) pending.push(compatClearing);
  if (mergeTempCleanup) pending.push(mergeTempCleanup);
  const downloading = downloadRuns.size || downloadQueue.length || sourceRetryTimers.size;
  if (!pending.length && !downloading) { quitReady = true; return; }
  event.preventDefault();
  if (downloading) {
    try { pauseAllTasks(); }
    catch (_) {
      dialog.showErrorBox('退出未完成', '无法保存下载暂停状态，已取消本次退出。请检查本地存储后重试。');
      return;
    }
  }
  for (const job of jobs) cancelCompatJob(job);
  for (const job of onlineJobs) { try { job.controller.abort(); } catch (_) {} }
  for (const task of mergeTasks) {
    if (task.status !== 'running') continue;
    task.cancelled = true;
    require('./src/native/merge-runner').stopMergeChildren(task);
  }
  let timer;
  // A stalled child or predecessor must cancel this quit, never skip cleanup or quit later.
  quitCleanup = Promise.race([
    Promise.allSettled(pending).then(() => true),
    new Promise(resolve => { timer = setTimeout(() => resolve(false), 10000); }),
  ]).then(completed => {
    clearTimeout(timer);
    quitCleanup = null;
    if (completed) app.quit();
    else dialog.showErrorBox('退出未完成', '任务清理超过 10 秒，已取消本次退出。应用未强制关闭，原始分集保留；任务仍在收尾，请稍后再次退出。');
  });
});
