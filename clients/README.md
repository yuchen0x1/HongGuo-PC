# HongGuo 原生客户端总览（Android 系 / Apple 系 / HarmonyOS NEXT）

> **统一状态：Apple（iOS/tvOS）与 HarmonyOS NEXT 为「源码与静态门禁完成；未编译、未安装、未实机验证、未上架」；Android 系仍为「源码脚手架（未编译、未安装、未实机验证）」。**
> 它们是在 Windows 环境编写的结构与规则脚手架，没有在本仓库经过 Gradle / Xcode / DevEco Studio 构建，
> 没有安装包、没有上架、没有真机验收。**不代表任何平台“已支持/已验收”**。
> 真实平台状态以 [`docs/platform-support-matrix.md`](../docs/platform-support-matrix.md) 为准；在矩阵达到“完整验收”并完成正式分发前，全部按“未开始/开发中”如实记录。

## 平台矩阵

| 平台 / 形态 | 目录 | 技术栈（候选，非定案） | 状态 |
| --- | --- | --- | --- |
| Android 手机 / 平板 / 折叠屏 | `clients/android/app` | Kotlin + Jetpack Compose + Media3 | 源码脚手架（未编译、未安装、未实机验证） |
| Android TV / Google TV / Fire TV | `clients/android/tv` | Kotlin + Compose for TV（10 英尺界面、D-pad 焦点）+ Media3 | 源码脚手架（未编译、未安装、未实机验证） |
| Android Automotive OS（车载） | `clients/android/automotive` | Kotlin 骨架（驾驶安全优先；**政策受限**，需按 OEM/类别/审核评估驻车视频可用性，不包装手机播放器绕过限制） | 源码脚手架（未编译、未安装、未实机验证；政策待评估） |
| Android 共享规则 | `clients/android/core` | 纯 Kotlin 模型 / 设置白名单 / 收藏 / 进度规则 | 源码脚手架（未编译、未测试） |
| iOS / iPadOS（iPhone、iPad） | `clients/apple/Apps/iOS` | Swift + SwiftUI + AVPlayer + Keychain | 源码脚手架（未编译、未安装、未实机验证） |
| tvOS / Apple TV | `clients/apple/Apps/tvOS` | Swift + SwiftUI tvOS 焦点引擎 + AVPlayer | 源码脚手架（未编译、未安装、未实机验证） |
| Apple 共享规则库 | `clients/apple/Sources/HongGuoCore`（`Package.swift`） | Swift Package `HongGuoCore` + XCTest（未运行） | 源码脚手架（未编译、未测试） |
| HarmonyOS NEXT（纯血鸿蒙，API 12） | `clients/harmony` | ArkTS + ArkUI（Stage 模型，DevEco Studio 工程） | 源码脚手架（未编译、未安装、未实机验证） |
| HarmonyOS 旧版（Android 兼容路径） | 另行评估 | 复用 Android 路径，单独登记版本与验收；APK 不等于 NEXT 支持 | 未开始 |
| 智能手表 | — | — | **明确不开发**（不在路线图承诺范围） |
| Windows 10/11 x64 | 仓库根（桌面应用） | Electron + React（现有正式发行版） | 正式支持（详见根 `README.md` 与支持矩阵；非本轮原生脚手架范围） |
| Linux / macOS 桌面 | 仓库根（Electron 桌面配置，P1/P2） | Electron + React | 见支持矩阵；不属于 `clients/` 原生脚手架 |
| Web / PWA、Docker / NAS | `web/`、`server/`、`docker/` 等（P8/P9，由各自实施记录） | React + Vite；Node.js 无头服务 | 见支持矩阵；不属于 `clients/` 原生脚手架 |

说明：上表“Electron”仅用于说明仓库根桌面应用技术栈；`clients/` 下任何原生源码都不包含 Electron、Desktop 桥接或 Node 运行时依赖（原生端不沿用 Node 入口/任意子进程，也不把 FFmpeg 当作现成移植方案）。

## 各平台目录与文档

- Android 系：`clients/android/`（见各模块 `README.md`）
- Apple 系：`clients/apple/`（总览 [`clients/apple/README.md`](apple/README.md)；[`Apps/iOS/README.md`](apple/Apps/iOS/README.md)；[`Apps/tvOS/README.md`](apple/Apps/tvOS/README.md)）
- HarmonyOS NEXT：`clients/harmony/`（见 [`clients/harmony/README.md`](harmony/README.md)）

## 共享协议与规则：以 JS 实现与夹具为准

- 共享模型、设置白名单、播放规则、同步协议与冲突规则的事实来源是仓库根 `src/core/`（尤其 `src/core/sync`）以及 `conformance/` 下的跨语言一致性夹具。
- 原生端（Kotlin / Swift / ArkTS）各自镜像了模型字段、实体 ID 格式、设置白名单与部分规则；**原生移植尚未进行跨语言一致性验证**（未运行 `conformance/` 夹具，也没有原生端单测/实机验证）。
- Apple 与 HarmonyOS NEXT 本轮已按 `src/core/*` 与 `conformance/sync/*.json` 逐项核对并修正静态不一致：`normalizeLocale` 大小写敏感导致合法 BCP-47 标签失效、Swift `String` 规范等价排序与 JS UTF-16 码元总排序不等价、`DownloadTask.status/bytes` 与 `WatchHistoryEntry.progress` 字段形状不符、HarmonyOS 自定义非契约错误码等；详见 `clients/apple/README.md` 与 `clients/harmony/README.md` 的「契约核对与修复」章节。修复仅在源码层面，**未编译、未运行**。
- 契约表述差异记录：`server/sync/index.mjs:244` 明确 `activeWindowMs` 不参与墓碑回收，回收条件为「180 天 + 全部未撤销设备 `ackCursor >= dataVersion`」；`CONTRACTS.md` §3/§4 中关于活跃窗口的文字描述与服务端实现存在表述差异，原生规则镜像按服务端实现对齐，待后续统一契约文档时收敛。
- 原生端目前只适合作为后续在对应 IDE 中继续开发与验证的起点：播放、下载、账号、HongGuo Sync（P10）均未接入；各端 README 的“后续验证清单”列出了进入下一阶段前必须完成的真机与商店验证项。
- 设置与同步边界在各端一致：仅可同步白名单字段（`locale`、`theme`、`playback.autoNext`、`playback.defaultQuality`、`playback.volume`、`downloads.quality`、`notifications.enabled`）进入同步模型；设备本地设置（代理、下载目录、窗口、托盘、GPU 安全模式、缩放等）不进入同步；凭据只允许进入平台安全存储（iOS Keychain / Android Keystore / HarmonyOS 安全存储），失败不降级明文。

## 静态检查（非编译检查）

```bash
node scripts/check-native-apple-harmony.cjs   # Apple + HarmonyOS 契约/安全/结构静态断言
```

该脚本动态读取 `src/core/*` 与 `conformance/sync/*` 的契约常量，对 Apple / HarmonyOS 做真实静态断言（白名单与错误码一致性、实体 ID 与 `SyncChange` 校验、总排序与 UTF-16 码元比较、墓碑 180 天与全部未撤销设备 ack、快照 `baseVersion > 0` 防复活、下载敏感字段剥离、Info.plist 后台模式仅 audio 与 ATS、Keychain Security API 且无明文回退、module.json5 权限范围、XCTest 用例数量、相对 import 路径可解析等）。输出会注明 **“static scaffold check only, not compilation”**；通过它绝不代表可编译、可安装或可用。

## 下一步真实构建条件（均尚未在 macOS / DevEco Studio 执行）

- Apple：macOS 13.0+ + Xcode 15.0+（Swift 5.9，iOS 16.0+ / tvOS 16.0+ SDK）；先在 `clients/apple` 运行 `swift test` 验证纯 Foundation 规则库与 XCTest（34 个用例），再按 `clients/apple/README.md` 在 Xcode 新建 App target 并入源码、配置 `Info.plist` 与签名。
- HarmonyOS NEXT：DevEco Studio 5.0+ + HarmonyOS NEXT API 12 SDK（`5.0.0(12)`）+ 本地签名证书；按 `clients/harmony/README.md` 打开工程、完成 hvigor 同步、`Build Module 'entry'`（HAP）并在 NEXT 真机/模拟器运行。

## 不做的事（本轮边界）

- 不声称任何平台已编译/已安装/已上架/已支持；不把源码脚手架写入支持矩阵的“通过”列。
- 不提交证书、签名材料、密钥库、Token 或任何明文凭据。
- 不为原生端复制桌面端下载/合并/代理管线；离线下载、后台播放、PiP、账号登录、HongGuo Sync 均需按各平台限制单独验证后再实现。
