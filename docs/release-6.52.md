# 红果短剧 6.52 发行准备：GPU 安全模式与拖动调整视频观看大小

6.52（内部 `6.52.0`）承接 `v6.51` 的 GPU 安全模式修复（Issue #61），并新增播放页视频区与选集栏之间的可拖动分隔条。`v6.51` 候选与 Test 已通过但未发布，其改动一并纳入本版。本文为发行准备稿；正式回执须在候选安装器、旧版更新提示及公开资产验证完成后补入。

## 改动范围

- 承接 `v6.51`：新增 `src/native/gpu-safety.js`（GPU 安全模式启动策略、Windows 系统日志扫描、编码器候选与设置判定）；安全模式调用 `app.disableHardwareAcceleration()`，不再附加 HEVC 硬解、忽略 GPU 黑名单与 `UseChromeOSDirectVideoDecoder` 开关，兼容转码仅使用 `libx264`。打包 Windows 且已有 `data.json`、用户未选择过 `gpu_safe_mode` 时，启动早期同步查询最近 7 天的 `nvlddmkm` Event 14 / `Display` Event 4101（`wevtutil` 限时 1.5 秒），命中则自动启用并保存；设置页「播放与缓存」新增「GPU 安全模式」开关，播放器在安全模式下强制开启兼容模式并锁定按钮。
- 新增播放器分隔条（`src/components/Player.jsx`、`src/components/Player.css`）：横屏播放页的视频区与右侧选集栏之间增加竖向分隔条，可鼠标或触摸左右拖动调整选集栏宽度（240–560px，视频区至少保留 320px）；双击或 `Home` / `Enter` 恢复默认 320px，方向键每次调整 16px；宽度保存于 `localStorage`（`hongguo:player-episode-width`）；竖屏、窄屏单列与小窗模式下隐藏。
- `scripts/check-window-layout.cjs` 新增分隔条、宽度持久化、最小视频宽度与拖动光标断言。
- 详细证据与限制见 `docs/issue-61-gpu-freeze.md`；`v6.50`、`v6.51` 未发布原因见 `docs/release-6.50.md`、`docs/release-6.51.md`。

## 当前验证

- 新增 `src/native/gpu-safety.test.cjs` 9 项与 `scripts/check-gpu-safety.cjs` 7 项（含强制 `linux` 平台模拟）均通过；`v6.51` 标签 Test 与 Windows 候选已通过。
- 本机全量单元测试 803/803 通过；`check-window-layout.cjs`、`check-player-navigation.cjs`、`check-player-recovery.cjs`、`src/components/check-ui-state.cjs` 与 `npm run build:react` 通过。
- 本机 `npm test` 的 124 项平台检查中 123 项通过；唯一失败为既有的 `check-installer-payload.cjs`（本机云同步目录 `dist/win-unpacked` 主程序被截断，6.49 发行文档已记录，与本轮改动无关）。本地构建产物不得发布，须以重新构建并通过门禁的 CI 候选为准。
- 尚需完成 Windows x64 候选安装器与 6.49.0→6.52.0 升级、旧版应用内更新提示验收。

## 发行约束

- 正式资产仅为 Windows x64 安装 EXE 与对应 `latest.yml`；必须保留旧客户端获取更新所需的清单。
- 候选升级基线为官方 6.49.0 安装包（`v6.50`、`v6.51` 未发布），SHA-256 为 `6654ab5f3151cea67da32691baa09659742618ee8db222e6b11843c06730e64d`。
- GPU 安全模式用于避免应用继续驱动异常显卡，不能修复 NVIDIA 驱动本身；未在发生冻结的实机上复测。
- 分隔条仅在横屏且窗口较宽时显示；未做真实鼠标拖动的界面自动化验收，仅有布局检查断言与 React 构建验证。
- 播放和下载来源仍按各线路与分集判断；本版未改播放取源链路。

## 待填写正式回执

- 冻结源码提交与标签、同提交 Test 和 Windows 候选运行编号及结论。
- 安装器与 `latest.yml` 的确切文件名、字节数、SHA-256。
- 旧版更新提示与实际升级结果、正式发布时间及发布流水线结论。
