# HongGuo Apple 平台（iOS / iPadOS / tvOS）源码脚手架

> **状态：源码与静态门禁完成；未编译、未安装、未上真机/模拟器验证、未上架。**
> 当前仓库在 Windows 环境编写，没有 Xcode / Swift 工具链，无法编译或运行任何 Swift 代码；
> 本目录只保证结构完整、规则与共享契约在静态层面逐项对齐，**不代表 iOS/iPadOS/tvOS 已支持**。
> 正式状态以 [`docs/platform-support-matrix.md`](../../../docs/platform-support-matrix.md) 为准（iPhone/iPad/Apple TV 均为“未开始”）。

## 目录

| 路径 | 内容 | 说明 |
| --- | --- | --- |
| `Package.swift` | Swift Package（swift-tools 5.9；macOS 13+，同时声明 iOS 16 / tvOS 16） | 仅 `HongGuoCore` 库 + `HongGuoCoreTests`；App 不通过 SPM 运行 |
| `Sources/HongGuoCore/` | 纯规则库（仅依赖 Foundation） | 模型、实体 ID 构造/解析、设置白名单、播放规则、同步排序与关键不变量 |
| `Tests/HongGuoCoreTests/` | XCTest 用例（34 个 `func test*`） | **未运行**（需 macOS + `swift test`） |
| `Apps/iOS/` | SwiftUI iOS/iPadOS 应用源码（不含 `.xcodeproj`） | 见 [`Apps/iOS/README.md`](Apps/iOS/README.md) |
| `Apps/tvOS/` | SwiftUI tvOS 10 英尺首页与播放源码 | 见 [`Apps/tvOS/README.md`](Apps/tvOS/README.md) |

## HongGuoCore 模块

| 文件 | 内容 | 与共享契约对齐情况 |
| --- | --- | --- |
| `Models.swift` | `Series`、`Episode`、`LibraryItem`、`PlaybackProgress`（`PlaybackIntent` ∈ sample/seek/reset/explicit，`resetGeneration`）、`WatchHistoryEntry`（`progress` 为 `PlaybackProgress` 对象）、`DownloadTask`（`DownloadBytes { received, total }` + 状态别名归一化）、`UserSettings`、`DeviceInfo`、`SyncChange`、`JSONValue` | 字段名与归一化对齐 `src/core/models.mjs`；容错解码（缺失/类型不符回退默认值，有限数字可转字符串，`sourceIds` 去空白去重，`episode.access` 小写且默认 `unknown`，时间戳夹到 8.64e15）；**未做跨语言夹具验证** |
| `EntityIds.swift` | 7 类实体 ID 构造 + `isValidIdToken` + `parse` / `matches` | 对齐 `src/core/sync/protocol.mjs` 的 ID 片段规则（1-160 码元、不含空白/冒号、总长 ≤ 200）与 `parseEntityId` |
| `SettingsRules.swift` | 默认设置、`syncableSettingKeys`、`deviceLocalSettingKeys`、`normalizeLocale/Theme/Quality/Volume`、`validate`、`normalize`、`applyPatch`、`pickSyncable`（嵌套 `SyncableSettings`）、`flattenSyncable`（点分扁平键） | 对齐 CONTRACTS §1 `settings.mjs`（白名单键为锁定契约；非法值忽略/回退，volume 保留 3 位小数并夹到 0..1；`normalizeLocale` 正则按小写串校验） |
| `PlaybackRules.swift` | `pickNextEpisode`（排序 `(vidIndex, vid, 原下标)`，尊重 `autoNext`）、`pickPreviousEpisode`、`resumePosition`（时长未知时不裁剪；否则裁剪到 `[0, max(0, duration-1)]`，保留 1 位小数）、`resetProgress` | 对齐 CONTRACTS §1 `playback.mjs`（`src/core/playback.mjs` 实现） |
| `SyncOrdering.swift` | `compareUTF16`（UTF-16 码元字典序）、`normalizeUpdatedAt`（无效→0；> now+5 分钟→now）、`compareOps` 总排序 `(updatedAt, deviceId, opId)`、`isWinner`、`sortedAscending`、`validateClientPayload` | 对齐 `src/core/sync/protocol.mjs` R4/R5/R6 与 `conformance/sync/protocol.json`；客户端载荷携带 `dataVersion` 报 `DATA_VERSION_NOT_ALLOWED` |
| `SyncRules.swift` | `canReclaimTombstone`（180 天 + 全部未撤销设备 `ackCursor >= dataVersion`）、`shouldDiscardOnSnapshotMissing`（`baseVersion > 0` 丢弃防复活）、`canRestoreAfterTombstone`、`stripDownloadFields`（11 允许字段 / 18 禁止字段）、`intentTier`、`resolveProgress`（reset 代际 / 意图优先级 / 总排序） | 对齐 `src/core/sync/conflict.mjs`、`server/sync/index.mjs` 与 `conformance/sync/{download,playback-progress,library}.json`；**纯规则镜像，不替代服务端裁决，原生同步引擎未接入** |

## 与 JS 共享核心的契约核对与修复（静态层面）

本轮逐项对照 `src/core/{models,settings,playback,result}.mjs`、`src/core/sync/{protocol,conflict}.mjs` 与 `conformance/sync/*.json`，修复以下不一致：

1. `SettingsRules.normalizeLocale`：Swift `NSRegularExpression` 默认大小写敏感，原实现把 `zh-CN`、`en-US` 等合法 BCP-47 标签误判为 `nil`；改为对小写串执行与 JS 相同的正则。
2. `SyncOrdering.compareOps`：Swift `String <` 使用 Unicode 规范等价排序，与 JS 的 UTF-16 码元字典序（R5）不等价；新增 `compareUTF16` 并用于 `deviceId`/`opId` 比较。
3. `Models.swift`：`DownloadTask.status` 默认值由非契约值 `queued` 改为 `pending` 并补齐状态别名映射；`bytes` 由 `Double` 改为 `DownloadBytes { received, total }`，与 `normalizeDownloadTask` 一致；`WatchHistoryEntry.progress` 由 `Double` 改为 `PlaybackProgress` 对象，与 `normalizeWatchHistoryEntry` 一致；`Series.sourceIds` 增加去空白与去重。
4. `EntityIds.swift` / `SyncOrdering.validateClientPayload`：补齐 `parseEntityId` 与 `validateChange` 的静态契约校验（含 `DATA_VERSION_NOT_ALLOWED`）。
5. 同步裁决事实以服务端为准：`server/sync/index.mjs:244` 明确 `activeWindowMs` **不参与**墓碑回收，回收条件是「180 天 + 全部未撤销设备 `ackCursor >= dataVersion`」；`SyncRules.canReclaimTombstone` 与 XCTest 按服务端实现对齐（CONTRACTS §3/§4 中关于活跃窗口的文字描述与服务端实现存在表述差异，需在后续统一契约文档时收敛）。

以上修复**仅完成源码与静态门禁对齐**；尚未在 macOS 上编译或运行 XCTest，也未运行 conformance 跨语言夹具。

## 在 macOS + Xcode 上的真实下一步构建（未执行）

所需环境：macOS 13.0+（Ventura）、Xcode 15.0+（Swift 5.9 工具链、iOS 16.0+ / tvOS 16.0+ SDK）、Apple Developer 账号（真机调试/分发签名）。

```bash
# 1) 仅验证纯 Foundation 规则库与 XCTest（未在本仓库运行过）
cd clients/apple
swift test
```

2) App 目标不使用 SPM 可执行目标：在 Xcode 15+ 新建 iOS App / tvOS App target（Minimum Deployments 16.0），把 `Sources/HongGuoCore/*.swift` 与对应 `Apps/<平台>/*.swift` 一起加入该 target（同一模块，无需 `import HongGuoCore`）；也可把本目录作为本地 Swift Package 依赖加入工程，再在各源文件添加 `import HongGuoCore`（当前 App 源码未写该导入）。
3) 按 `Apps/iOS/README.md` / `Apps/tvOS/README.md` 配置 `Info.plist`、签名与本地 Team，然后在模拟器/真机运行；首次编译需按所选 Xcode/SDK 修正 Swift 并发/Sendable 与 API 可用性诊断。
4) 编译与 `swift test` 通过后，再用 `conformance/sync/*.json` 补做 JS ↔ Swift 跨语言一致性验证，并按支持矩阵规则更新状态。

## 未编译 / 未验证（明确清单）

- 所有 Swift 文件与新增的 `SyncRules.swift` 均**未编译**；首次在 Xcode 打开时可能需要按所选 Xcode/SDK 版本修正编译诊断（例如 Swift 并发/Sendable 提示、API 可用性）。
- `HongGuoCoreTests`（34 个用例）**未运行**；与 JS 的跨语言一致性（`conformance/` 夹具）**未做**。
- 真实分集播放、后台音频、PiP、离线下载、Keychain、iPad 多窗口、App Store 审核均**未验证**（详见各 App README）。
- 依赖与权限边界：不使用 Node/任意子进程；不把 FFmpeg 当作现成移植方案；ByteVC2 等未验证编码不支持（明确提示）。
