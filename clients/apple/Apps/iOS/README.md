# HongGuo iOS / iPadOS（SwiftUI + AVPlayer）— 源码脚手架

> **状态：源码脚手架（未编译、未安装、未在 iPhone/iPad 真机或模拟器运行、未上架）。**
> 本目录不包含 `.xcodeproj`，也不保证在 Xcode 中一次编译通过；需按下面的步骤建 target 并处理编译诊断。
> 当前不代表 iOS/iPadOS 已支持；路线图为 P4，支持矩阵状态为“未开始”。

## 文件

| 文件 | 职责 |
| --- | --- |
| `HongGuoApp.swift` | `@main` 入口；注入 `LibraryStore`（环境对象）与 `ContentRepository`（环境值）；按主题设置 `preferredColorScheme` |
| `RootView.swift` | 紧凑宽度：`TabView`（首页/搜索/资料库/设置）；常规宽度（iPad）：`NavigationSplitView` 侧栏 + 详情多栏 |
| `HomeView.swift` | `GET /api/catalog/home`；加载/空/失败状态；横向内容架 |
| `SearchView.swift` | `GET /api/search?q=&page=`；提交式搜索、加载更多去重、空结果提示 |
| `LibraryView.swift` | 本机资料库：收藏/追剧/管理分类 + 最近观看（不访问网络） |
| `SeriesDetailView.swift` | `GET /api/series/:id`；头部、收藏/追剧、续播按钮、分集列表（已看/进度/未看） |
| `PlayerView.swift` | `AVPlayer` + SwiftUI `VideoPlayer`；`AVPlayerItem` 状态 KVO；`pickNextEpisode` 切集、`resumePosition` 续播；每 5 秒/暂停保存 `sample`，播完写 `completed`；从头播放写 `reset`（`resetGeneration+1`）；不支持格式明确提示 |
| `ContentRepository.swift` | `ContentRepository` 协议 + `HttpContentRepository`（`/api`，`{ok,data}` 信封解析，错误脱敏不含 URL/签名参数）；`AppConfig` 服务器地址解析与校验 |
| `LibraryStore.swift` | `Application Support/HongGuo/library.json` 原子写；损坏文件另存 `library.corrupt-*.json` 并回退空资料库；不含任何凭据 |
| `KeychainStore.swift` | `SecItemAdd` / `SecItemCopyMatching` / `SecItemUpdate` / `SecItemDelete` 封装；保存同步令牌、账号会话密文、同步 deviceId；失败抛错，**不回退 UserDefaults/明文** |
| `Theme.swift` | 颜色令牌（语义对齐 DESIGN.md：画布/侧栏/表面/文字/珊瑚红 accent `#C8383D` 等，自适应浅深色）、加载状态、海报卡片、时长格式化 |
| `Info.plist` | 后台音频声明仅 `audio`；ATS 只允许本地网络；无 PiP、无跟踪权限 |

`Sources/HongGuoCore/*.swift`（仓库 `clients/apple/Sources/HongGuoCore`）提供模型与规则，需要一并加入 App target（同一模块）。

## 在 Xcode 中配置（未在本仓库执行）

1. 打开 Xcode（建议 15+），`File > New > Project > iOS > App`：
   - Product Name：`HongGuo`；Interface：`SwiftUI`；Language：`Swift`；
   - Bundle Identifier：`com.hongguo.app`；
   - Minimum Deployments：**iOS 16.0**；取消勾选 Core Data / Tests（需要时自行添加）。
2. 删除模板生成的 `ContentView.swift` 与 `HongGuoApp.swift`（避免 `@main` 重复），把以下文件拖入工程并勾选 App target：
   - `clients/apple/Apps/iOS/*.swift`（**不要**把 `README.md`、`Info.plist` 加入 Copy Bundle Resources）；
   - `clients/apple/Sources/HongGuoCore/*.swift`。
3. `Info.plist` 合并（二选一）：
   - **推荐**：Target > Build Settings > `INFOPLIST_FILE` 设为 `Apps/iOS/Info.plist`（相对仓库路径需与工程所在目录对应），并关闭 `GENERATE_INFOPLIST_FILE`；或
   - 把 `Apps/iOS/Info.plist` 的关键字符合并到 Xcode 自动生成的 Info.plist（Build Settings > Info.plist Values / 直接编辑），保留 `UIBackgroundModes = [audio]`、`NSAppTransportSecurity > NSAllowsLocalNetworking = true`、`UIApplicationSceneManifest > UIApplicationSupportsMultipleScenes = true`。
   - 若出现 “Multiple commands produce Info.plist”，说明 `Info.plist` 同时被加入 Copy Bundle Resources，需从 Resources 移除。
4. 签名与 Capabilities：选择本地 Team 做模拟器/真机调试；本脚手架**不启用** Push Notifications、Background Modes 的其他模式、App Groups、iCloud 等能力。`KeychainStore` 使用应用自身默认 Keychain 访问组，无需额外 entitlement。
5. 服务器地址：默认 `http://127.0.0.1:8787`（模拟器可访问 Mac 本机）。可用环境变量 `HONGGUO_API_BASE_URL` 覆盖，或在 App “设置 > 服务器” 中修改（保存在 UserDefaults，仅非敏感配置）。

### xcodegen 备选

如使用 [XcodeGen](https://github.com/yonaskolb/XcodeGen)（本仓库未提供/未验证其配置），核心要点：
`targets.HongGuo.type: application`、`platform: iOS`、`deploymentTarget: "16.0"`、`bundleId: com.hongguo.app`、
`info.path: Apps/iOS/Info.plist`、`sources` 包含 `Apps/iOS/*.swift`（排除 `Info.plist`）与 `Sources/HongGuoCore/*.swift`。
生成的 `.xcodeproj` 与签名材料不要手工提交前未经确认。

## Info.plist 说明（plist 不支持注释，在此解释）

- `UIBackgroundModes = [audio]`：**仅**后台音频。未声明 `voip`、`location`、`fetch`、`processing`、`remote-notification` 等任何其他模式。
- **不声明 Picture-in-Picture（`AVPictureInPictureController` 未使用）**：视频画中画需单独评估与验证，不能把后台音频能力当作视频后台播放。
- `NSAppTransportSecurity`：只包含 `NSAllowsLocalNetworking = true`（本地网络/开发调试），**没有** `NSAllowsArbitraryLoads`，也不对任意域名全局放开。生产环境必须使用 HTTPS；如需自定义 CA/域名例外，必须按域名逐一评估并在审核前移除。
- 未添加 `NSUserTrackingUsageDescription`、相机、麦克风、相册、定位等无关权限与用途说明。
- `UIApplicationSceneManifest > UIApplicationSupportsMultipleScenes = true`：为 iPad 多窗口预留；需在真机验证多窗口/分屏行为。
- 应用版本 `0.1.0 (1)` 为脚手架占位，不代表产品版本。

## 安全与数据边界

- 播放地址（`PlayPayload.sources[].url`，通常带签名/时效）只在内存中交给 `AVPlayer`，不写入 `LibraryStore`、不写日志、不进错误文案；`RepositoryError` 的 UI 文案为固定中文或经脱敏（剥离 URL）。
- `LibraryStore` 只保存收藏/追剧/管理、播放进度、共享设置、`localActorId`；`localActorId` 不是 HongGuo Sync 的 `deviceId`。
- 同步令牌/账号会话密文/同步 `deviceId` 只能经 `KeychainStore` 保存（`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`，`kSecAttrSynchronizable = false`）。Keychain 失败时调用方必须提示重新登录或停止同步，**不降级到 UserDefaults/明文文件**；当前脚手架尚未接入登录与同步页面，Keychain 仅在“设置 > 自检”中做可用性探测。
- 不包含任何 Electron/Node/Web 代码或桥接。

## 后续验证清单（均未完成）

- [ ] 在 Xcode 中编译通过（处理 Swift 并发/Sendable 诊断、`LabeledContent`/`toolbarColorScheme` 等 API 的可用性）。
- [ ] 在 macOS 运行 `swift test`（`HongGuoCoreTests`）；并补 JS ↔ Swift 跨语言一致性夹具（`conformance/`）。
- [ ] **AVPlayer 真实分集播放**：对真实服务端 `/api/series/:id/play` 返回的 HLS（`.m3u8`）与 MP4 线路逐项验证；ByteVC2/其它编码不支持时的错误提示确认；线路过期/403 的处理。
- [ ] **后台音频**：真机验证 `AVAudioSession` playback + `UIBackgroundModes=audio` 下锁屏/切后台持续出声、控制中心媒体控制（当前未接 `MPNowPlayingInfoCenter`/`MPRemoteCommandCenter`）。
- [ ] **画中画（PiP）**：单独评估与实现，不得与后台音频混为一谈；当前未声明、未实现。
- [ ] **离线下载**：验证可用媒体下载 API、HLS 离线授权（`AVAssetDownloadURLSession`/FairPlay）与格式许可限制；若不允许则明确降级为在线播放并更新支持矩阵。
- [ ] **Keychain**：真机锁屏/重启后读写、卸载重装、iCloud Keychain 关闭场景；确认任何失败路径都没有明文回退。
- [ ] **App Store 审核合规**：内容与第三方来源合规、隐私营养标签、ATS（生产强制 HTTPS）、账号删除（若接入登录）、无未声明后台模式/权限。
- [ ] **iPad 多窗口 / 分屏 / 横竖屏 / 外接键盘**：`NavigationSplitView` 布局、`horizontalSizeClass` 切换、多窗口场景数据一致性。
- [ ] 可达性（动态字体/旁白/对比度）、深色模式、长列表性能。
- [ ] HongGuo Sync（P10）接入与多设备冲突验证；当前“设置 > 同步与安全”如实显示“未接入”。
- [ ] 真实 iPhone 与 iPad 实机验收、签名/分发路径确认后，才可按支持矩阵规则更新状态。
