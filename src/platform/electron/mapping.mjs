// Electron 适配层静态映射表（纯数据，无全局访问）。
// ELECTRON_SERVICE_MAPPING：AppServices 方法名 -> preload.js 暴露的真实 electronAPI 方法名；null 表示 preload 没有对应能力。
// 测试会静态解析 preload.js 的方法名集合并校验这里引用的每个名字都真实存在。

export const ELECTRON_SERVICE_MAPPING = Object.freeze({
  // 目录 / 首页
  'catalog.home': 'browseList',
  'catalog.browse': 'browseList',
  'catalog.series': 'getPublicDetails',
  'catalog.episodes': 'getSeriesEpisodes',
  // 搜索
  'search.query': 'searchSeries',
  // 在线播放
  'playback.prepare': 'prepareOnlinePlay',
  'playback.saveProgress': 'savePlaybackPosition',
  'playback.history': 'getWatchHistory',
  // 下载队列
  'downloads.list': 'getDownloadTasks',
  'downloads.start': 'downloadSingleEpisode',
  'downloads.pause': 'stopDownload',
  'downloads.resume': 'retryTask',
  'downloads.remove': 'deleteTask',
  // 本机剧库 / 收藏 / 观看记录
  'library.local': 'getSeriesList',
  // preload 未暴露收藏/追剧写入（当前由渲染层 localStorage 维护），不得伪造成功。
  'library.favorite': null,
  'library.follow': null,
  'library.records': 'getWatchHistory',
  // 官方账号
  'account.status': 'getAccountStatus',
  'account.logout': 'logoutAccount',
  'account.officialRecords': 'getAccountHistory',
  // 设置
  'settings.get': 'getSettings',
  'settings.update': 'saveSettings',
  // 应用更新（实际是否支持由主进程按平台判断，适配器只透传结果）
  'update.check': 'checkAppUpdate',
  'update.download': 'downloadAppUpdate',
  'update.install': 'installAppUpdate',
  // 同步在 P10 前未接入：由服务层直接返回 available:false，不经过 Electron 桥。
  'sync.status': null,
  // 诊断
  'diagnostics.info': 'getDiagnostics',
  'diagnostics.export': 'exportDiagnostics',
  // 系统能力（system.capabilities 由服务层根据 bridge.capabilities 提供）
  'system.capabilities': null,
  'system.openExternal': 'openExternalUrl',
  'system.openFolder': 'openFolder',
});

// 备用 electronAPI 方法：仅在主映射缺少必要 payload 字段时按明确条件选用（仍须真实存在于 preload.js）。
export const ELECTRON_SERVICE_ALTERNATES = Object.freeze({
  // payload 只有 path 没有 taskId 时，用 showInFolder(path) 在文件管理器中定位文件。
  'system.openFolder': Object.freeze(['showInFolder']),
});

// 事件名 -> preload.js 的订阅器方法名（返回 unsubscribe 函数）。事件载荷为纯数据。
export const ELECTRON_EVENT_SOURCES = Object.freeze({
  'downloads.progress': 'onDownloadProgress',
  'downloads.taskAdded': 'onDownloadTaskAdded',
  'downloads.completed': 'onDownloadCompleted',
  'downloads.failed': 'onDownloadFailed',
  'downloads.stopped': 'onDownloadStopped',
  'downloads.queueChanged': 'onDownloadQueueChanged',
  'account.updated': 'onAccountUpdated',
  'playback.progress': 'onOnlinePlayProgress',
  'playback.diagnostics': 'onOnlinePlayDiagnostics',
  'watchHistory.updated': 'onWatchHistoryUpdated',
  'storage.error': 'onStorageError',
  'update.state': 'onAppUpdateState',
});
