# HongGuo tvOS / Apple TV（SwiftUI 焦点引擎 + AVPlayer）— 源码脚手架

> **状态：源码脚手架（未编译、未安装、未在 Apple TV 实机或模拟器运行、未上架）。**
> Apple TV 的 App Store 审核、地区可用性、tvOS 后台/下载限制均**未评估**；路线图为 P5，支持矩阵状态为“未开始”。
> 本目录不是 iOS 手机界面的放大版：首页是独立的 10 英尺布局（顶部栏 + 横向内容架 + 大字号 + 焦点记忆）。

## 文件

| 文件 | 职责 |
| --- | --- |
| `HongGuoTvApp.swift` | `@main` 入口；注入 `ContentRepository` 环境值；深色外观 |
| `TVHomeView.swift` | 10 英尺首页：顶部栏；`ScrollView(.horizontal)` + 双行 `LazyHGrid` 内容架；`@FocusState` 管理焦点；焦点态（放大 + 白色描边 + 阴影）；焦点记忆（`UserDefaults` 键 `tv.focus.lastItemId`，启动/返回时恢复上次聚焦卡片，失效则回到第一张）；加载/空/失败状态；`TVRoute` + `NavigationStack` 跳转 `TVPlayerView` |
| `TVPlayerView.swift` | `AVPlayer` + `VideoPlayer`；`AVPlayerItem` 状态 KVO + 播完通知；遥控器：`onPlayPauseCommand` 与 `VideoPlayer` 原生控制层承担播放/暂停/拖动；可聚焦控制条（播放/暂停、快退 15 秒、快进 15 秒、上一集、下一集）与“选集”横向列表（`@FocusState` + `@Environment(\.isFocused)` 焦点样式）；`pickNextEpisode` 切集与播完自动下一集；只接受 HLS/MP4 http(s) 线路，其它明确提示 |

## 在 Xcode 中配置（未在本仓库执行）

1. 新建 `tvOS > App` 工程：Product Name `HongGuoTv`，Interface `SwiftUI`，Language `Swift`，Bundle Identifier `com.hongguo.app.tv`，Minimum Deployments **tvOS 16.0**。
2. 把 `clients/apple/Apps/tvOS/*.swift`、`clients/apple/Apps/iOS/ContentRepository.swift` 与 `clients/apple/Sources/HongGuoCore/*.swift` 加入 tvOS target（同一模块）。
   - `ContentRepository.swift` 只依赖 Foundation/SwiftUI，可在 tvOS 复用；其 `AppConfig` 的 `HONGGUO_API_BASE_URL` 环境变量与 UserDefaults 地址配置同样适用，但 tvOS 暂无设置页，默认使用 `http://127.0.0.1:8787`。
   - 不需要加入 `Apps/iOS` 下的其它文件（`LibraryStore`、`KeychainStore`、`Theme` 等 tvOS 端尚未接入）。
3. 网络：tvOS 的 ATS 同样要求 HTTPS 或本地网络例外；调试本地服务时需在 tvOS target 的 Info.plist 加入 `NSAppTransportSecurity > NSAllowsLocalNetworking = true`（**不要**全局 `NSAllowsArbitraryLoads`）。生产必须 HTTPS。
4. 无需任何后台模式、本地下载或额外权限声明；本脚手架未集成 StoreKit、Top Shelf、TV Provider 等能力。

## 已有行为（设计意图）

- 首页进入即加载 `GET /api/catalog/home`；空片单时显示“暂无内容”，不伪造内容。
- 卡片获得焦点时放大并显示白色焦点环；方向键移动焦点，确认键进入播放页；焦点 ID 写入 `UserDefaults`，再次进入或返回首页时恢复。
- 播放页按 `seriesId` 加载 `GET /api/series/:id` 与 `GET /api/series/:id/play`，默认从第一集开始（后续可接入续播指针/同步）。
- 播完写入自动下一集判定：`PlaybackRules.pickNextEpisode(..., autoNext: true)`；tvOS 暂未持久化“自动下一集”偏好与播放进度。

## 未验证 / 待办（均未完成）

- [ ] 在 Xcode 中编译通过（`onPlayPauseCommand`、`@Environment(\.isFocused)` 按钮样式、`VideoPlayer` 与 overlay 叠加的 API 可用性）。
- [ ] 在 Apple TV 模拟器/实机验证遥控器全流程：方向键焦点导航、焦点不丢失、焦点记忆恢复、确认键进入播放、返回键回首页。
- [ ] 验证 `VideoPlayer` 原生控制层与自定义控制条的焦点冲突、遥控器播放/暂停/快进快退、长时间播放稳定性。
- [ ] 真实分集播放（HLS/MP4）、`AVPlayerItem` 失败提示、切集与播完自动下一集。
- [ ] tvOS 本地进度/偏好持久化与 HongGuo Sync（P10）；本脚手架未接入。
- [ ] 无障碍（焦点朗读、对比度、动态字体）与 10 英尺可读性实测。
- [ ] Apple TV App Store 审核要求、地区可用性、分发与更新路径；如受限按路线图记录未开始/受阻原因。
- [ ] `HongGuoCoreTests` 与 JS 跨语言一致性夹具（与 iOS 共用，未运行）。
