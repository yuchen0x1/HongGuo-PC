# HongGuo Apple 平台（iOS / iPadOS / tvOS）源码脚手架

> **状态：源码脚手架（未编译、未安装、未上真机/模拟器验证、未上架）。**
> 当前仓库在 Windows 环境编写，没有 Xcode / Swift 工具链，无法编译或运行任何 Swift 代码；
> 本目录只保证结构完整、规则与共享契约对齐，**不代表 iOS/iPadOS/tvOS 已支持**。
> 正式状态以 [`docs/platform-support-matrix.md`](../../../docs/platform-support-matrix.md) 为准（iPhone/iPad/Apple TV 均为“未开始”）。

## 目录

| 路径 | 内容 | 说明 |
| --- | --- | --- |
| `Package.swift` | Swift Package（swift-tools 5.9；macOS 13+，同时声明 iOS 16 / tvOS 16） | 仅 `HongGuoCore` 库 + `HongGuoCoreTests`；App 不通过 SPM 运行 |
| `Sources/HongGuoCore/` | 纯规则库（仅依赖 Foundation） | 模型、实体 ID、设置白名单、播放规则、同步排序原语 |
| `Tests/HongGuoCoreTests/` | XCTest 用例 | **未运行**（需 macOS + `swift test`） |
| `Apps/iOS/` | SwiftUI iOS/iPadOS 应用源码（不含 `.xcodeproj`） | 见 [`Apps/iOS/README.md`](Apps/iOS/README.md) |
| `Apps/tvOS/` | SwiftUI tvOS 10 英尺首页与播放源码 | 见 [`Apps/tvOS/README.md`](Apps/tvOS/README.md) |

## HongGuoCore 模块

| 文件 | 内容 | 与共享契约对齐情况 |
| --- | --- | --- |
| `Models.swift` | `Series`、`Episode`、`LibraryItem`、`PlaybackProgress`（`PlaybackIntent` ∈ sample/seek/reset/explicit，`resetGeneration`）、`WatchHistoryEntry`、`DownloadTask`、`UserSettings`、`DeviceInfo`、`SyncChange`、`JSONValue` | 字段名对齐 `docs/cross-platform-architecture.md` §3.1 与 `src/core/models.mjs`；容错解码（缺失/类型不符回退默认值，有限数字可转字符串，`episode.access` 小写且默认 `unknown`，时间戳夹到 8.64e15）；**未做跨语言夹具验证** |
| `EntityIds.swift` | `series:<sid>:episode:<vid>`、`series:<sid>:resume`、`library:<sid>`、`watch:<sid>:<vid>`、`settings:user`、`device:<deviceId>`、`download:<owner>:<taskId>` | 对齐 `src/core/models.mjs` 实体 ID 格式 |
| `SettingsRules.swift` | 默认设置、`syncableSettingKeys`、`deviceLocalSettingKeys`、`normalizeLocale/Theme/Quality/Volume`、`validate`、`normalize`、`applyPatch`、`pickSyncable`（嵌套 `SyncableSettings`）、`flattenSyncable`（点分扁平键） | 对齐 CONTRACTS §1 `settings.mjs`（白名单键为锁定契约；非法值忽略/回退，volume 保留 3 位小数并夹到 0..1） |
| `PlaybackRules.swift` | `pickNextEpisode`（排序 `(vidIndex, vid, 原下标)`，尊重 `autoNext`）、`pickPreviousEpisode`、`resumePosition`（时长未知时不裁剪；否则裁剪到 `[0, max(0, duration-1)]`，保留 1 位小数）、`resetProgress` | 对齐 CONTRACTS §1 `playback.mjs`（`src/core/playback.mjs` 实现） |
| `SyncOrdering.swift` | `normalizeUpdatedAt`（无效→0；> now+5 分钟→now）、`compareOps` 总排序 `(updatedAt, deviceId, opId)`、`isWinner`、`sortedAscending` | 只提供排序原语；**完整冲突合并（收藏逐字段、watch 代际、playback resetGeneration/意图优先级、设置逐字段、墓碑因果）未移植**，以 JS 实现与 `conformance/` 夹具为准 |

## 在 macOS 上继续开发

```bash
# 仅规则库（未在本仓库运行过）
cd clients/apple
swift test
```

App 目标不使用 SPM 可执行目标：在 Xcode 新建 iOS App / tvOS App target 后，把
`Sources/HongGuoCore/*.swift` 与对应 `Apps/<平台>/*.swift` 一起加入该 target（同一模块，无需 `import HongGuoCore`）。
也可以把本目录作为本地 Swift Package 依赖加入工程，再在各源文件添加 `import HongGuoCore`（当前 App 源码未写该导入）。

## 未编译 / 未验证（明确清单）

- 所有 Swift 文件均**未编译**；首次在 Xcode 打开时可能需要按所选 Xcode/SDK 版本修正编译诊断（例如 Swift 并发/Sendable 提示、API 可用性）。
- `HongGuoCoreTests` **未运行**；与 JS 的跨语言一致性（`conformance/` 夹具）**未做**。
- 真实分集播放、后台音频、PiP、离线下载、Keychain、iPad 多窗口、App Store 审核均**未验证**（详见各 App README）。
- 依赖与权限边界：不使用 Node/任意子进程；不把 FFmpeg 当作现成移植方案；ByteVC2 等未验证编码不支持（明确提示）。
