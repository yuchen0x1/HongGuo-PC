// Electron 组合入口：把 createElectronBridge 与 createAppServices 组合成可直接注入 UI 的服务对象。
// 约定（docs/cross-platform-architecture.md §2.3）：只有 src/main.jsx（composition root）可以导入本文件；
// 本轮不修改 main.jsx / App.jsx，仅提供能力与静态映射表供后续渐进迁移。
// 不在模块顶层访问 window 或任何全局：electronAPI / window 一律由调用方作为参数传入。
import { createAppServices } from '../../services/app-services.mjs';
import { createElectronBridge } from './electron-bridge.mjs';

export {
  ELECTRON_EVENT_SOURCES,
  ELECTRON_SERVICE_ALTERNATES,
  ELECTRON_SERVICE_MAPPING,
} from './mapping.mjs';
export {
  createElectronBridge,
  describeThrownError,
  mapLegacyErrorCode,
  normalizeElectronResult,
  sanitizeLegacyMessage,
  sanitizeThrownMessage,
} from './electron-bridge.mjs';

// 用已取得的 electronAPI 对象创建 Electron 平台服务。
export function createElectronServices(electronAPI, options = {}) {
  const settings = options && typeof options === 'object' ? options : {};
  const bridge = createElectronBridge(electronAPI, settings);
  return createAppServices({
    bridge,
    platform: typeof settings.platform === 'string' && settings.platform ? settings.platform : 'electron',
    capabilities: settings.capabilities,
  });
}

// 从类 window 对象（含 electronAPI 属性）创建服务；window 缺失或未注入 preload 时服务仍可构造（各方法返回 UNSUPPORTED）。
export function createElectronServicesFromWindow(win, options = {}) {
  const electronAPI = win && typeof win === 'object' ? win.electronAPI : undefined;
  return createElectronServices(electronAPI, options);
}
