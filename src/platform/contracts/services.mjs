// AppServices v1 契约常量（纯数据；不依赖任何平台/运行时全局，不实现业务逻辑）。
// 目标契约见 docs/cross-platform-architecture.md §2.3 与 .local/analysis/wave1/CONTRACTS.md §2。
// 所有服务方法统一返回 Promise<AppResult>；可选最后参数 context = { signal?, requestId? }。
import { SYNC_PROTOCOL_VERSION } from '../../core/version.mjs';

// 服务域（与架构文档 §2.3 的分组一致）。
export const SERVICE_DOMAINS = Object.freeze([
  'catalog',
  'search',
  'playback',
  'downloads',
  'library',
  'account',
  'settings',
  'update',
  'sync',
  'diagnostics',
  'system',
]);

// 可 invoke 的服务方法全名（domain.method）。共 31 个；事件订阅方法（downloads.onProgress）另列在 SERVICE_EVENTS。
export const SERVICE_METHODS = Object.freeze([
  'catalog.home',
  'catalog.browse',
  'catalog.series',
  'catalog.episodes',
  'search.query',
  'playback.prepare',
  'playback.saveProgress',
  'playback.history',
  'downloads.list',
  'downloads.start',
  'downloads.pause',
  'downloads.resume',
  'downloads.remove',
  'library.local',
  'library.favorite',
  'library.follow',
  'library.records',
  'account.status',
  'account.logout',
  'account.officialRecords',
  'settings.get',
  'settings.update',
  'update.check',
  'update.download',
  'update.install',
  'sync.status',
  'diagnostics.info',
  'diagnostics.export',
  'system.capabilities',
  'system.openExternal',
  'system.openFolder',
]);

// 事件名常量：稳定名称 + 纯数据载荷（不传 Electron 事件对象或 DOM 事件）。
export const SERVICE_EVENT_NAMES = Object.freeze({
  DOWNLOADS_PROGRESS: 'downloads.progress',
});

export const SERVICE_EVENTS = Object.freeze(Object.values(SERVICE_EVENT_NAMES));

// 同步在 P10 接入前只能报告不可用，不得伪造成功（架构文档 §2.3 / §4.5）。
export const SYNC_UNAVAILABLE_REASON = 'P10_NOT_WIRED';

export function syncUnavailableStatus() {
  return { available: false, protocol: SYNC_PROTOCOL_VERSION, reason: SYNC_UNAVAILABLE_REASON };
}

// 返回方法名副本，避免调用方修改冻结常量数组本身（数组已冻结，这里仍给新数组便于消费）。
export function serviceMethodNames() {
  return [...SERVICE_METHODS];
}

export function serviceEventNames() {
  return [...SERVICE_EVENTS];
}
