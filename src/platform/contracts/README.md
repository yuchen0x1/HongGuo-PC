# `src/platform/contracts` — 跨平台纯契约

只有纯数据、常量与 JSDoc 类型说明，不含任何平台实现，也不访问 `window` / `process` / Node / Electron 全局。

- `services.mjs`：AppServices v1 的域、方法名（31 个可调用方法）、事件名常量、同步不可用状态（`P10_NOT_WIRED`）。
- `ports.mjs`：平台适配端口契约（`StoragePort`、`SecureStorePort`、`HttpPort`、`FileSystemPort`、`MediaPlayerPort`、`BackgroundTaskPort`、`NotificationPort`、`PermissionPort`、`WindowPort`、`UpdaterPort`、`SystemMediaControlsPort`、`CastingPort`）与能力键 `CAPABILITY_KEYS`。

约定：

- 服务实现位于 `src/services/app-services.mjs`，只允许依赖 `src/core/**` 与 `src/platform/contracts/**`。
- Electron 适配实现位于 `src/platform/electron/**`，由应用入口 `src/main.jsx`（composition root）注入；本目录不得被服务层反向导入实现。
- 端口契约描述目标形状；各平台适配器按 `docs/cross-platform-architecture.md` §2.4 与支持矩阵逐项实现并验收，未实现的能力必须报 `false`/`UNSUPPORTED`，不得声称已支持。
