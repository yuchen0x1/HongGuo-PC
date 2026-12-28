# HongGuo Android 系客户端（源码脚手架）

> **状态：源码脚手架 —— 未编译、未安装、未实机/模拟器验证，没有任何构建工件。**
>
> 当前开发机为 Windows，且**没有 Android SDK、没有 Gradle、没有 adb、没有网络**，无法解析依赖或产出 APK/AAB。
> 本目录只把平台工程骨架、共享协议模型和关键平台约束落成可读的 Kotlin/Gradle 源码，便于在联网的 Android Studio / Gradle 环境继续。
> 平台支持矩阵（`docs/platform-support-matrix.md`）中的 Android 手机 / 平板 / 折叠屏 / Android TV / Google TV / Fire TV / Android Automotive OS 仍为「未开始」，本目录不构成平台支持证据。

## 1. 模块表

| 模块 | 路径 | 插件 | 关键依赖 | 内容 | 状态 |
| --- | --- | --- | --- | --- | --- |
| `:core` | `core/` | `java-library` + `kotlin("jvm")` | JUnit 4（仅测试） | 纯 Kotlin/JVM 模型与规则：`Models.kt`、`EntityIds.kt`、`SettingsRules.kt`、`PlaybackRules.kt`、`SyncEnvelope.kt`，与 JS `src/core/*.mjs` 语义对齐（不引用任何 Android API） | 源码；JUnit 测试**未运行** |
| `:app` | `app/` | `com.android.application` + Kotlin + Compose | Compose BOM、Material3、Activity Compose、Lifecycle、Media3（exoplayer/ui/session） | 手机 / 平板 / 折叠屏：Compose 自适应双栏（`NavigationBar` ↔ `NavigationRail`）、边到边、Media3 `ExoPlayer`+`PlayerView` 播放页、`MediaSessionService` 前台播放服务、SharedPreferences 资料库、HTTP 内容仓库 | 源码；未编译/未安装 |
| `:tv` | `tv/` | `com.android.application` + Kotlin + Compose | Compose for TV（`androidx.tv:tv-foundation`、`androidx.tv:tv-material`）、Media3（exoplayer/ui） | Android TV / Google TV / Fire TV：10 英尺独立首页（顶栏 首页/搜索/我的 + `TvLazyColumn`/`TvLazyRow` 内容架）、D-pad 焦点与焦点记忆（`FocusRequester` + `rememberSaveable`）、方向键播放页 | 源码；未编译/未在 TV 模拟器或实机验证 |
| `:automotive` | `automotive/` | `com.android.application` + Kotlin + Compose | 仅 Compose（**不含 Media3/播放器**） | Android Automotive OS：`AutomotivePolicy` 安全门（仅明确驻车且非 UX 限制才允许进入视频界面；受限时不可用媒体键恢复）、极简安全提示页 | 源码；**政策/类别/OEM 审核前不发布**，无播放器实现 |

根工程文件：`settings.gradle.kts`、`build.gradle.kts`、`gradle.properties`、`gradle/libs.versions.toml`、`gradle/wrapper/gradle-wrapper.properties`、`.gitignore`。

## 2. 版本与工具链（均未联网校验）

- Gradle `8.9`（仅提供 `gradle-wrapper.properties`，**没有提交 `gradle-wrapper.jar`**）。
- Android Gradle Plugin `8.7.3`、Kotlin `2.0.21`（含 `org.jetbrains.kotlin.plugin.compose`，Kotlin 2.0 起 Compose 编译器随 Kotlin 发布）。
- `compileSdk = 35`、`targetSdk = 35`；`:app`/`:tv` `minSdk = 26`，`:automotive` `minSdk = 29`。JDK 17。
- Compose BOM `2024.10.01`、Media3 `1.5.1`、`androidx.tv:tv-foundation` / `tv-material` `1.0.0-alpha11`（TV 库版本为离线估计值，联网后请按 Google Maven 实际可用版本核对并同步修改 `gradle/libs.versions.toml`）。
- `PlaybackService` 使用 Media3 `DefaultMediaNotificationProvider.Builder#setChannelId/setChannelName` 与 `setSmallIcon`（`@OptIn(UnstableApi::class)`）；若所选 Media3 次版本 API 有差异，以官方文档为准调整。

## 3. 构建前置与命令（未执行，供联网环境参考）

1. 安装 JDK 17、Android SDK（Platform 35、Build-Tools、Platform-Tools）。
2. 在 Android Studio（Koala/Ladybug 及以上）直接 `Open` 本目录 `clients/android`，同意同步；或在已安装 Gradle 8.9 的终端执行：

   ```bash
   cd clients/android
   gradle wrapper --gradle-version 8.9   # 本仓库没提交 wrapper jar，先生成或用 Android Studio 自动生成
   ./gradlew :core:test                  # JVM 单元测试（CoreRulesTest）
   ./gradlew :app:assembleDebug -PhongguoApiBase=https://your-hongguo-server.example
   ./gradlew :tv:assembleDebug -PhongguoApiBase=https://your-hongguo-server.example
   ./gradlew :automotive:assembleDebug
   ```

3. 服务端地址：`:app` 与 `:tv` 通过 Gradle 属性 `hongguoApiBase` 注入 `BuildConfig.HONGGUO_API_BASE`，默认值 `https://hongguo.example.invalid`（不可解析占位域名）。三段代码只接受 **HTTPS**，Manifest 均为 `usesCleartextTraffic="false"`，不提供明文回退；本机联调可经由 HTTPS 反向代理或受信测试证书，**不要**把签名播放地址写入日志或提交到仓库。
4. 服务端点（与 `server/` 的 `AppResult` 信封一致）：`GET /api/health`、`/api/catalog/home`（仅 TV）、`/api/search?q=&page=`、`/api/series/{id}`、`/api/series/{id}/play?vid=&quality=`。若服务端尚未实现或不可达，界面显示中文错误与错误码，不伪造片单。

## 4. 各模块说明

### 4.1 `:core`（与 JS 共享核心语义对齐）

> 说明：本模块在 W1 的 JS 核心（`src/core/models.mjs`、`settings.mjs`、`playback.mjs`、`sync/protocol.mjs`）落地后已按其实现对齐；跨语言 conformance 夹具尚未接入。

- `EntityIds`：`series:<seriesId>:episode:<vid>`（`episodeKey`/`progressEntityId`）、`series:<seriesId>:resume`、`library:<seriesId>`、`watch:<seriesId>:<vid>`、`settings:user`、`device:<deviceId>`、`download:<owner>:<taskId>`，与 `src/core/models.mjs` 字符串格式一致。
- `SettingsRules`：`DEFAULT_SETTINGS`、`SYNCABLE_KEYS`（`locale`、`theme`、`playback.autoNext`、`playback.defaultQuality`、`playback.volume`、`downloads.quality`、`notifications.enabled`）、`DEVICE_LOCAL_KEYS`（`proxy`、`downloadDirectory`、`windowBounds`、`closeToTray`、`gpuSafeMode`、`zoomFactor`、`trayEnabled`、`deviceLocal`）、`validatePatch`、`applyPatch`、`pickSyncable`。归一化与 JS 一致：`theme`/`quality` 去空白转小写、`volume` 限 0..1 并四舍五入到 3 位小数、`locale` 按 BCP-47 风格归一化；补丁中嵌套字段优先于扁平点分键；设备本地字段不进入同步载荷。
- `PlaybackRules`：`pickNextEpisode`（按 `vidIndex` 排序，并列按 `vid`、再按原顺序；`autoNext=false` 返回 `null`）、`resumePosition` / `computeResumePosition`（无进度或 `completed` → 0；时长已知时裁剪到 `[0, duration-1]`，时长未知时仅保证非负；四舍五入到 0.1 秒——与 `src/core/playback.mjs` 一致）；另含 `pickPreviousEpisode`。
- `SyncEnvelope`：`validateChange`、`normalizeUpdatedAt`、`compareOps` 总排序 `(updatedAt, deviceId, opId)`、`parseEntityId` 对齐 `src/core/sync/protocol.mjs` 的基础规则（错误码如 `OP_ID_INVALID`、`ENTITY_ID_MISMATCH`）。**仅覆盖信封与排序**：完整冲突合并（逐字段合并、观看/进度代际与墓碑、`resetGeneration`/意图优先级、下载元数据 owner 等）与协议协商（N/N-1）尚未移植，后续必须以 JS `src/core/sync/conflict.mjs` 与 conformance 夹具为准逐条补齐并加测试；在此之前不得声称 HongGuo Sync 可用（P10）。
- 测试 `core/src/test/kotlin/com/hongguo/core/CoreRulesTest.kt`（JUnit4）覆盖 EntityIds / Settings / Playback / 信封校验与排序，**本机没有运行**。

### 4.2 `:app`（手机 / 平板 / 折叠屏）

- **自适应布局**（`MainActivity.kt`）：单 Activity + Compose；`BoxWithConstraints` 以 `maxWidth >= 600.dp` 区分：窄屏 `Scaffold` + `NavigationBar` 底部导航，宽屏（平板、折叠屏展开）`NavigationRail` 双栏；触控目标 `heightIn(min = 48.dp)`，关键控件带 `contentDescription`；当前页签、打开的剧集、正在播放的剧集/分集通过 `rememberSaveable` 跨配置变化/折叠/进程重建保持。`enableEdgeToEdge()` 全面屏，Manifest 声明 `resizeableActivity="true"` 与 `configChanges` 支持分屏与折叠态。
- **主题**（`ui/theme/Theme.kt`）：RED CINEMA token（`#C8383D` 强调色、浅暖灰画布 `#FAF9F7`、深炭画布 `#121110` 等）映射到 Material3 `lightColorScheme`/`darkColorScheme`。
- **权限与清单**：`INTERNET`、`POST_NOTIFICATIONS`（Android 13+ 启动时请求，拒绝不阻断本地功能）、`FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_MEDIA_PLAYBACK`、`WAKE_LOCK`；`PlaybackService` 声明 `android:foregroundServiceType="mediaPlayback"` 与 `androidx.media3.session.MediaSessionService` intent-filter；`usesCleartextTraffic="false"`；`backup_rules.xml` / `data_extraction_rules.xml` 排除本机资料库存储。
- **播放**（`player/PlayerScreen.kt`）：Media3 `ExoPlayer` + `AndroidView(PlayerView)`；`Player.Listener` 回调状态/播放中/错误；每 5 秒与暂停/退出时保存进度（`PlaybackIntent.SAMPLE` / `EXPLICIT`），`DisposableEffect` 中 `release()`；下一集/上一集与结束后自动连播都走 `:core` 的 `PlaybackRules`（`pickNextEpisode`）。**已知差距**：播放页使用独立 `ExoPlayer` 实例，尚未改为 `MediaController` 连接 `PlaybackService` 的 `MediaSession`；因此后台播放/系统媒体控制目前只是服务骨架，界面播放与后台服务尚未打通。
- **后台服务**（`playback/PlaybackService.kt`）：`MediaSessionService` + `MediaSession` + `ExoPlayer`；`DefaultMediaNotificationProvider` 媒体通知渠道（`hongguo_playback` / `红果播放`）；`onTaskRemoved` 在仍在播放时保持会话，否则 `stopSelf()`。
- **本机存储**（`data/LibraryStore.kt`）：`SharedPreferences("hongguo_library")` + `org.json`，保存收藏/观看记录/播放进度/设置（字段与 `:core` 模型一致）；`synchronized` 串行读写；JSON 损坏时回退为空集/默认设置并记录类名日志；**不保存任何账号 Cookie/令牌/明文凭据**。
- **网络**（`network/ContentRepository.kt`）：接口 + `HttpContentRepository`（`HttpURLConnection` + `org.json`），解析 `{ ok, data }` / `{ ok:false, error }` 信封；HTTPS 校验、超时、错误码映射（`TIMEOUT`/`NETWORK_ERROR`/`VALIDATION_ERROR`/`QUALITY_UNAVAILABLE` 等）；错误信息与日志不包含完整 URL/查询串，播放地址不落盘。

### 4.3 `:tv`（Android TV / Google TV / Fire TV）

- **独立 10 英尺界面**（`TvHomeScreen.kt`）：不使用手机底部导航/`NavigationRail`；顶栏「首页 / 搜索 / 我的」+ `TvLazyColumn` 内容架 + 每行 `TvLazyRow` 卡片（`TvSeriesCard` 220×150dp，标题 20sp，顶栏标题 34sp，行标题 26sp，水平安全边距 56dp）；剧集详情左侧信息 + 右侧 `TvLazyColumn` 选集。
- **D-pad 与焦点记忆**：卡片通过 `clickable` 可聚焦，`onFocusChanged` 驱动放大 1.06 与高亮边框（`TvColors.FocusRing`）；`FocusRegistry` 登记每个焦点项的 `FocusRequester`，焦点 id 通过 `rememberSaveable`（`TvApp` 的 `focusMemory`）保存，页签切换/数据加载/从播放页返回后由 `LaunchedEffect` 请求上次焦点，失败则回退到第一个可用焦点。懒加载未组合的卡片无法被直接恢复（回退到首个可用项），需模拟器实测改进。
- **播放**（`TvPlayerScreen.kt`）：Media3 `ExoPlayer` + `PlayerView`（`useController=false`），整页持有焦点并用 `onKeyEvent` 处理：左/右 快退/快进 10 秒、确认键 播放/暂停（错误态重试）、上/下 上一集/下一集、返回键退出；结束后用 `pickNextEpisode` 自动连播。
- **数据**（`data/TvRepository.kt`）：独立只读 HTTP 仓库（`/api/health`、`/api/catalog/home`、`/api/search`、`/api/series/{id}`、`/api/series/{id}/play`），HTTPS-only，不写日志。
- **清单**：`android.software.leanback required=true`、`android.hardware.touchscreen required=false`、`LEANBACK_LAUNCHER`、`INTERNET`、`usesCleartextTraffic="false"`；不声明 `android.software.picture_in_picture`。
- **Banner**：`res/drawable/tv_banner.xml` 只是 320×180 的 vector 占位，**上架 Google Play / Amazon Appstore 前必须替换为真实 320×180 xhdpi PNG/JPG 品牌 Banner**；Fire TV 走 Amazon Appstore，需单独验证遥控器按键与商店要求。未在 TV 模拟器或实机运行。

### 4.4 `:automotive`（Android Automotive OS）

- **安全门**（`AutomotivePolicy.kt`）：`parkingAllowed(drivingState, uxRestricted)` 仅当 `drivingState == PARKED` 且 `!uxRestricted` 时为 `true`；`shouldPausePlayback` 为其反面；`canResumeByMediaKey` 在受限/非驻车时恒为 `false`（`MEDIA_KEY_RESUME_WHILE_RESTRICTED = false`）；`DrivingStateSource` 为抽象接口，`PlaceholderDrivingStateSource` 永远返回「未知 + UX 限制激活」（默认禁止，绝不误放行）。
- **界面**（`MainActivity.kt`）：极简安全提示页。默认/行驶/受限：只显示「行驶中已暂停视频，请驻车后使用」，不播放任何音视频；驻车且未受限（需真实状态源接入后才会出现）：仅显示「驻车视频能力待政策/类别审核接入」占位。
- **刻意不做的事**：不声明车载视频应用类别（不杜撰类别名）、不提供任何播放器实现（模块不依赖 Media3）、Activity `exported="false"` 且不带 `LAUNCHER` intent-filter（AAOS 默认无 launcher，正式入口待审核后再定）、不绕过 UX 限制。真实行驶状态/UX 限制 API 的接入点留 TODO，需在政策与类别评估、实际 SDK 验证后补全。
- **发布门槛**：Google Play for AAOS、OEM 与系统版本的政策/类别审核通过前**不得发布本模块**；若视频类别不被允许，应改为合规的音频/媒体控制形态或延后，并在路线图/矩阵记录原因。
- `DrivingStateSource` 的真实实现与 `AutomotivePolicy` 目前**没有 JVM 单元测试**（后续可把 `AutomotivePolicy.kt` 移入 `:core` 或新增测试模块）。

## 5. 静态检查（不是编译）

```bash
node scripts/check-native-android.cjs
```

该脚本只做静态结构与文本断言：文件存在性、XML 可被 `@xmldom/xmldom` 解析、Manifest 权限/组件/特性、`libs.versions.toml` 别名与 `libs.*` 引用一致、Kotlin 关键符号与禁用词（无 Electron/Node 引用、无绝对本机路径/密钥）。**通过它不代表可编译、可安装或可运行。**

## 6. 后续验证清单（必须在真实环境执行并记录证据）

- [ ] 联网后首次 Gradle 同步：核对 `libs.versions.toml` 全部版本可解析（尤其 `androidx.tv` alpha 与 Media3 1.5.1 的通知 Provider API）。
- [ ] `:core:test` 通过；把 `CoreRulesTest` 期望值与 JS `src/core` 及 conformance 夹具做跨语言比对；再补冲突规则完整移植与测试。
- [ ] 手机 / 平板 / 折叠屏真机（或等效模拟器）：安装启动、折叠展开/旋转/分屏状态保持、48dp 触控目标与 TalkBack 语义、深浅色主题。
- [ ] 真实分集播放：H.264/AAC 的 HLS 或 MP4 解码、ByteVC2 分集不支持提示、断网/过期地址错误文案、播放结束自动连播。
- [ ] 后台播放：`PlaybackService` 前台通知（Android 13+ `POST_NOTIFICATIONS` 授权与拒绝两种路径）、通知栏/锁屏/耳机媒体键控制、`onTaskRemoved` 行为、厂商省电策略；并把 `PlayerScreen` 改为 `MediaController` 连接同一 `MediaSession`。
- [ ] 下载：SAF 目录授权与持久 URI 权限、前台服务下载队列、暂停/恢复/重试/空间不足（本轮**未实现**，只有 `DownloadStatus` 枚举与说明）。
- [ ] TV 模拟器/实机：D-pad 全流程、焦点不丢失、内容架滚动、长时间播放、Fire TV 遥控器差异、320×180 真实 Banner 与商店上架要求。
- [ ] AAOS：OEM 模拟器/实机驻车↔行驶切换、UX 限制激活瞬间暂停（接入播放器后）、媒体键不能恢复、真实 `DrivingStateSource` 接入、政策/类别/OEM 审核结论记录到矩阵。
- [ ] 凭据与安全：如后续加入登录，只允许 Android Keystore/加密存储，拒绝明文回退；继续禁止日志输出签名播放地址。

## 7. 与仓库其他部分的关系

- 不修改 `src/`、`server/`、`web/`、`main.js`、`preload.js` 或桌面 Electron 代码；本目录不被桌面构建引用。
- 共享语义以 `.local/analysis/wave1/CONTRACTS.md`、`docs/cross-platform-architecture.md`、`docs/platform-roadmap.md`（P3/P5/P7）、`docs/platform-support-matrix.md` 为准；如与 JS 实现出现分歧，以 JS 实现 + conformance 夹具为准修正 Kotlin 侧。
