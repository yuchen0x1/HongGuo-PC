# Issue 61：播放中画面冻结（GPU 驱动重置）的 GPU 安全模式

日期：2026-12-20。状态：源码已修复并通过离线检查；未升版、未发布、未在发生冻结的实机上复测。

## 现象与证据

- Issue #61 由用户本机守护脚本自动提交：6.49.0 播放中画面冻结、声音继续、鼠标可动，窗口/DWM 探针仍响应，只能长按电源重启。
- 冻结起始瞬间（19:43:56）系统日志出现 `nvlddmkm` Event 14（GPU 命令重试失败 CMDre）；用户按下救援热键并发送 `Win+Ctrl+Shift+B` 后出现 `nvlddmkm` Event 153（驱动超时恢复）。
- 当时设置为 `compat_mode=True`、`cache_next_episode=True`、`picture_in_picture_mode=custom`，显卡为 RTX 4060 Ti / 驱动 621.47。
- 应用侧长期硬编码三个 GPU 开关：`PlatformHEVCDecoderSupport,PlatformHEVCEncoderSupport`、`ignore-gpu-blocklist`、`disable-features=UseChromeOSDirectVideoDecoder`；兼容转码在 Windows 默认优先 `h264_nvenc` 等硬件编码器。这些路径会在驱动已异常时继续驱动 GPU，但本次冻结发生在显示输出层，应用内无法自行解冻。

## 修改

新增 `src/native/gpu-safety.js`（纯策略 + Windows 事件日志扫描）：

- **GPU 安全模式启动策略**：安全模式下调用 `app.disableHardwareAcceleration()`（必须在 ready 之前），不再附加 HEVC 硬解 / 忽略黑名单 / DirectVideoDecoder 开关；正常模式保持原有三个开关不变。
- **自动判定**：仅打包后的 Windows 应用、`data.json` 已存在且用户从未保存过 `gpu_safe_mode` 时，启动早期同步查询系统日志（`wevtutil`，限时 1.5 秒，失败按无事件处理）。最近 7 天内存在 `nvlddmkm` Event 14 或 `Display` Event 4101（TDR 恢复）时，自动启用安全模式并保存 `gpu_safe_mode: true`、`gpu_safe_mode_auto: true`。用户明确关闭后不再自动开启；新资料（无 `data.json`）不扫描，避免把其他程序事件算到本应用。
- **兼容转码**：安全模式下 `pickH264Encoder` 只探测并选择 `libx264`，不再尝试 NVENC/QSV/AMF/MF，避免兼容转码再次占用显卡。
- **设置与播放器**：设置页「播放与缓存」新增「GPU 安全模式」开关（需重启生效；自动开启时显示来源说明）；播放器在安全模式下强制开启兼容模式并锁定按钮，保证无硬件加速时 HEVC 片源仍可经软件转码播放。
- 新增 `gpu_safe_mode` 到设置白名单；保存关闭时清除自动标记，保存其他设置时保留自动标记。

## 验证

- 新增 `src/native/gpu-safety.test.cjs` 9 项：启动策略/开关顺序、设置文件读取、事件 XML 解析（含 7 位小数秒）、事件筛选窗口与签名、显式/自动判定、Windows 查询参数与失败降级、编码器候选。
- 新增 `scripts/check-gpu-safety.cjs` 7 项：通过真实 `main.js` 加载验证正常启动、显式安全模式、打包自动检测、未打包/新资料/明确关闭不自动开启、设置合并语义、安全模式只探测 `libx264`、正常模式仍选硬件编码。
- 本机真实 `scanWindowsGpuHangEventsSync()` 约 49 ms 返回 0 条；本机无匹配的 Event 14/4101（仅有 12-16 的 Event 153，不触发）。
- 全量单元测试 803/803 通过；`node scripts/check-compat-lifecycle.cjs` 14 项、`check-player-recovery.cjs` 15 项、`src/components/check-ui-state.cjs` 全部通过；`npm run build:react` 通过。
- `npm test` 中 124 项平台检查有 123 项通过；唯一失败为既有 `check-installer-payload.cjs`（本机云同步目录 `dist/win-unpacked` 主程序被截断，6.49 发行文档已记录，与本轮改动无关）。

## 后续（Issue #62）

- Issue #62 于 2026-12-21 19:26 自动上报同一现象（画面冻结、声音继续、鼠标可动），应用版本仍为 6.49.0，显卡 RTX 4060 Ti / 驱动 621.47；系统日志含 12-20 15:20、12-20 19:43、12-21 19:26 的 `nvlddmkm` Event 14 及 12-21 18:45 的 `LiveKernelReports\WATCHDOG` 转储。
- 该上报早于 6.52 发布（21:15）。升级到 6.52 后，首次启动时 7 天窗口内即可命中这些 Event 14，自动启用 GPU 安全模式；若 6.52+ 仍出现冻结，说明需要进一步排查驱动或增加运行中检测，应重新打开 issue。

## 限制

- 未在反馈者机器或真实 GPU 冻结场景复测；安全模式的作用是避免应用继续驱动已异常的显卡，不能修复 NVIDIA 驱动本身，也不能让已经冻结的显示输出恢复。
- 自动检测依赖 Windows 系统日志可读；`wevtutil` 不可用、超时或日志被清理时不会自动开启，用户仍可在设置中手动开启。
- 未构建或发布新的安装包，未更改正式应用版本。
