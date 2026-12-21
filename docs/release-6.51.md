# 红果短剧 6.51 冻结候选记录（未发布）

> 状态更新：`v6.51` 标签冻结后未发布、不移动；其 GPU 安全模式改动已并入 `6.52`（见 `docs/release-6.52.md`）。`v6.51` 标签的 Test 与 Windows 候选均通过，但新增的播放器分隔条在标签之后提交，为避免移动标签而将两者合并为 `6.52` 发布。

6.51（内部 `6.51.0`）承接 `v6.50` 的 GPU 安全模式修复（Issue #61），并修复其测试脚本在非 Windows CI 主机上的平台依赖。本文为发行准备稿；正式回执须在候选安装器、旧版更新提示及公开资产验证完成后补入。

## 改动范围

- 新增 `src/native/gpu-safety.js`：GPU 安全模式启动策略、Windows 系统日志扫描、编码器候选与设置判定。
- 安全模式调用 `app.disableHardwareAcceleration()`，不再附加 HEVC 硬解、忽略 GPU 黑名单与 `UseChromeOSDirectVideoDecoder` 开关；兼容转码仅使用 `libx264`。正常模式保持原有三个开关与硬件编码优先顺序不变。
- 打包 Windows 且已有 `data.json`、用户未选择过 `gpu_safe_mode` 时，启动早期同步查询最近 7 天的 `nvlddmkm` Event 14 / `Display` Event 4101（`wevtutil` 限时 1.5 秒，失败按无事件），命中则自动启用并保存 `gpu_safe_mode: true` / `gpu_safe_mode_auto: true`；用户明确关闭后不再自动开启；新资料不扫描。
- 设置页「播放与缓存」新增「GPU 安全模式」开关（保存后需重启）；播放器在安全模式下强制开启兼容模式并锁定按钮。
- 设置白名单加入 `gpu_safe_mode`；保存关闭时清除自动标记，保存其他设置时保留自动标记。
- `scripts/check-gpu-safety.cjs` 在测试上下文中显式模拟 `process.platform`，Windows 打包自动检测用例不再依赖 CI 主机平台；本机已验证在 `win32` 与强制 `linux` 两种平台下均通过。
- 详细证据与限制见 `docs/issue-61-gpu-freeze.md`；`v6.50` 未发布原因见 `docs/release-6.50.md`。

## 当前验证

- 新增 `src/native/gpu-safety.test.cjs` 9 项与 `scripts/check-gpu-safety.cjs` 7 项，均通过（含强制 `linux` 平台模拟）。
- 本机全量单元测试 803/803 通过；`check-compat-lifecycle.cjs`、`check-player-recovery.cjs`、`src/components/check-ui-state.cjs` 与 `npm run build:react` 通过。
- 本机 `npm test` 的 124 项平台检查中 123 项通过；唯一失败为既有的 `check-installer-payload.cjs`（本机云同步目录 `dist/win-unpacked` 主程序被截断，6.49 发行文档已记录，与本轮改动无关）。本地构建产物不得发布，须以重新构建并通过门禁的 CI 候选为准。
- 本机真实系统日志扫描约 49 ms 返回 0 条匹配事件（本机仅有 12-16 的 `nvlddmkm` Event 153，不在触发范围内）。
- 尚需完成 Windows x64 候选安装器与 6.49.0→6.51.0 升级、旧版应用内更新提示验收。

## 发行约束

- 正式资产仅为 Windows x64 安装 EXE 与对应 `latest.yml`；必须保留旧客户端获取更新所需的清单。
- 候选升级基线为官方 6.49.0 安装包（`v6.50` 未发布），SHA-256 为 `6654ab5f3151cea67da32691baa09659742618ee8db222e6b11843c06730e64d`。
- GPU 安全模式用于避免应用继续驱动异常显卡，不能修复 NVIDIA 驱动本身；未在发生冻结的实机上复测。
- 播放和下载来源仍按各线路与分集判断；本版未改播放取源链路。

## 待填写正式回执

- 冻结源码提交与标签、同提交 Test 和 Windows 候选运行编号及结论。
- 安装器与 `latest.yml` 的确切文件名、字节数、SHA-256。
- 旧版更新提示与实际升级结果、正式发布时间及发布流水线结论。
