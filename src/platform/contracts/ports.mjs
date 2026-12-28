// 平台适配端口契约（纯常量 + JSDoc 文档；不实现任何平台逻辑，不访问任何运行时全局）。
// 依据 docs/cross-platform-architecture.md §2.2 / §2.4。各平台适配器（Electron/Web/Android/iOS/HarmonyOS/…）
// 实现同名端口；本文件只描述形状，不包含 Electron IPC、Node 内置模块或浏览器 API 调用。

export const PORT_NAMES = Object.freeze({
  STORAGE: 'StoragePort',
  SECURE_STORE: 'SecureStorePort',
  HTTP: 'HttpPort',
  FILE_SYSTEM: 'FileSystemPort',
  MEDIA_PLAYER: 'MediaPlayerPort',
  BACKGROUND_TASK: 'BackgroundTaskPort',
  NOTIFICATION: 'NotificationPort',
  PERMISSION: 'PermissionPort',
  WINDOW: 'WindowPort',
  UPDATER: 'UpdaterPort',
  SYSTEM_MEDIA_CONTROLS: 'SystemMediaControlsPort',
  CASTING: 'CastingPort',
});

/**
 * @typedef {Object} PortContract
 * @property {string} name 端口名（与 PORT_NAMES 的值一致）
 * @property {string} responsibility 职责（对应架构文档 §2.4）
 * @property {ReadonlyArray<string>} required 实现必须提供的方法名（异步方法返回 Promise；事件订阅返回幂等 unsubscribe）
 * @property {string} notes 约束与平台差异说明
 */

// 每个端口的必需方法清单；返回统一 AppResult 信封或纯数据，禁止把平台异常文本当作错误码。
export const PORT_CONTRACTS = Object.freeze({
  StoragePort: Object.freeze({
    name: 'StoragePort',
    responsibility: '普通本地持久化（非敏感设置、剧库、观看历史、待同步队列等），按命名空间/版本键读写。',
    required: Object.freeze(['get', 'set', 'remove', 'keys']),
    notes: '只存可序列化数据；不得存放令牌、Cookie、代理密码等凭据（交给 SecureStorePort）。Web 后端可为服务端存储，不得默认 localStorage 放凭据。',
  }),
  SecureStorePort: Object.freeze({
    name: 'SecureStorePort',
    responsibility: '账号会话、同步令牌、代理密码等敏感值的系统安全存储。',
    required: Object.freeze(['isAvailable', 'get', 'set', 'remove']),
    notes: 'Electron 使用 safeStorage 且拒绝 basic_text 明文回退；不可用时明确返回 SECURE_STORE_UNAVAILABLE，只保留会话内存，不落明文。',
  }),
  HttpPort: Object.freeze({
    name: 'HttpPort',
    responsibility: 'HTTP(S) 传输、代理配置、凭据注入、超时与取消。',
    required: Object.freeze(['request', 'setProxy', 'testProxy']),
    notes: 'request({ method, url, headers?, body?, timeoutMs?, signal? }) -> Promise<{ status, headers, body }>；仅 HTTP/HTTPS；错误信息不得包含带签名查询串的完整 URL。',
  }),
  FileSystemPort: Object.freeze({
    name: 'FileSystemPort',
    responsibility: '下载目录、原子写入、路径校验、打开文件夹、NAS 挂载目录、目录选择。',
    required: Object.freeze(['readText', 'writeAtomic', 'remove', 'exists', 'stat', 'listDirectory', 'openFolder', 'showInFolder', 'pickDirectory']),
    notes: 'destination 对 UI 为不透明描述（本地路径、SAF URI、NAS 路径等），UI 不解析；写入必须原子替换并校验目标位于允许根目录内。',
  }),
  MediaPlayerPort: Object.freeze({
    name: 'MediaPlayerPort',
    responsibility: '播放、缓冲、切集、后台/画中画、系统媒体会话；封装平台播放器（HTML5 video / Media3 / AVPlayer 等）。',
    required: Object.freeze(['prepare', 'play', 'pause', 'seek', 'stop', 'setPlaybackRate', 'getState', 'onStateChange']),
    notes: '播放状态机、续播位置、连播与自动下一集规则在 core；端口只执行指令并上报事件。ByteVC2 维持不支持结论。',
  }),
  BackgroundTaskPort: Object.freeze({
    name: 'BackgroundTaskPort',
    responsibility: '下载队列、转码/合并后台任务、失败重试与恢复、完成通知触发。',
    required: Object.freeze(['list', 'start', 'pause', 'resume', 'cancel', 'remove', 'onProgress']),
    notes: '任务状态枚举、重试/退避、并发槽、取消确认与清理策略由 core 定义；Android 前台服务/WorkManager、iOS URLSession 后台传输按平台限制实现。',
  }),
  NotificationPort: Object.freeze({
    name: 'NotificationPort',
    responsibility: '下载完成、更新可用、追剧提醒等本地通知。',
    required: Object.freeze(['isSupported', 'requestPermission', 'notify']),
    notes: '当前状态（Electron Notification + 托盘）需在各平台实测后声明支持；未授权时返回 CAPABILITY_UNAVAILABLE/PERMISSION_DENIED，不静默丢弃提示。',
  }),
  PermissionPort: Object.freeze({
    name: 'PermissionPort',
    responsibility: '存储、通知、网络、媒体库等运行时权限的查询与请求。',
    required: Object.freeze(['status', 'request']),
    notes: 'status(name) -> Promise<AppResult<{ state: "granted"|"denied"|"prompt"|"unavailable" }>>；桌面文件对话框/路径权限与 Android 运行时权限模型不同，由适配器映射。',
  }),
  WindowPort: Object.freeze({
    name: 'WindowPort',
    responsibility: '主窗口、置顶、最大化/全屏、窗口布局与缩放、小窗/画中画、窗口记忆。',
    required: Object.freeze(['minimize', 'toggleMaximize', 'close', 'isMaximized', 'setAlwaysOnTop', 'setLayout', 'setZoom', 'onStateChange']),
    notes: '移动/TV/车载无传统窗口，由各平台生命周期/焦点系统替代；桌面窗口记忆属于设备本地设置，不同步。',
  }),
  UpdaterPort: Object.freeze({
    name: 'UpdaterPort',
    responsibility: '检查、下载、校验、安装、取消与重启；版本比较、渠道与平台适用性判定在 core。',
    required: Object.freeze(['check', 'download', 'cancelDownload', 'install', 'getState', 'onStateChange']),
    notes: '不得把 Windows x64 NSIS 逻辑套用到其他平台；Linux/商店/Web/Docker 各自实现并如实标注支持范围。',
  }),
  SystemMediaControlsPort: Object.freeze({
    name: 'SystemMediaControlsPort',
    responsibility: '锁屏/通知栏/控制中心/遥控器媒体键与“正在播放”信息（MediaSession/MPNowPlayingInfoCenter 等）。',
    required: Object.freeze(['setNowPlaying', 'setPlaybackState', 'setPositionState', 'clear', 'onCommand']),
    notes: '桌面当前以播放器内部控件为主，尚未接入系统媒体控制；能力查询 systemMediaControls 在接入前必须为 false/available:false。',
  }),
  CastingPort: Object.freeze({
    name: 'CastingPort',
    responsibility: 'DLNA/投屏设备发现与控制（桌面保留现有 SSDP/DLNA 能力）。',
    required: Object.freeze(['discover', 'start', 'control', 'stop']),
    notes: 'Web 受浏览器局域网发现限制；TV 通常作为接收端而非发送端；移动端按平台能力评估，不默认承诺。',
  }),
});

// 能力查询键（点分路径，供 UI 按能力呈现/禁用功能，而非猜测 userAgent 或 process.platform）。
// 语义：值为 true 表示可用；false/缺失/非 true 表示不可用；详细说明对象放 capabilities.<domain> 下。
export const CAPABILITY_KEYS = Object.freeze({
  DOWNLOADS_BACKGROUND: 'downloads.background',
  DOWNLOADS_PROGRESS_EVENTS: 'downloads.progressEvents',
  PLAYBACK_COMPAT_TRANSCODE: 'playback.compatTranscode',
  PLAYBACK_CASTING: 'playback.casting',
  PLAYBACK_ONLINE_STREAMING: 'playback.onlineStreaming',
  LIBRARY_FAVORITE: 'library.favorite',
  LIBRARY_FOLLOW: 'library.follow',
  SYNC: 'sync',
  SYSTEM_MEDIA_CONTROLS: 'systemMediaControls',
  NOTIFICATIONS: 'notifications',
  SECURE_STORE: 'secureStore',
  UPDATER: 'update',
});

// 读取点分能力路径；capabilities 非对象或路径缺失时返回 undefined（不抛异常）。
export function capabilityValue(capabilities, key) {
  if (!capabilities || typeof capabilities !== 'object' || typeof key !== 'string' || !key) return undefined;
  let current = capabilities;
  for (const part of key.split('.')) {
    if (!current || typeof current !== 'object' || !Object.prototype.hasOwnProperty.call(current, part)) return undefined;
    current = current[part];
  }
  return current;
}

// 仅当能力值严格为 true 时视为可用；对象形态（如 { available: true }）不自动当作 true。
export function hasCapability(capabilities, key) {
  return capabilityValue(capabilities, key) === true;
}
