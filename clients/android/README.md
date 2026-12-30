# HongGuo Android 系客户端（已本地编译，未实机验收）

> **状态：2026-12-30 已在本机 Windows 完成最终源码副本的 Gradle 构建与 APK 核验（`:core:test` 21/21、`:app:testDebugUnitTest` 6/6 通过，app / TV / Automotive 三个 debug APK 通过 `aapt2` 校验）。**
>
> **仍未做**：无真机/模拟器安装与运行、无真实上游内容播放验收、无 release 构建与发布签名；debug APK 仅使用 Android SDK 自动生成的 debug 签名。
> 平台支持矩阵（`docs/platform-support-matrix.md`）中的 Android 手机 / 平板 / 折叠屏 / Android TV / Google TV / Fire TV / Android Automotive OS 仍为「未开始」，本目录的编译产物不构成平台支持证据或正式支持声明。

## 1. 模块表

| 模块 | 路径 | 插件 | 关键依赖 | 内容 | 编译状态 |
| --- | --- | --- | --- | --- | --- |
| `:core` | `core/` | `java-library` + `kotlin("jvm")` | JUnit 4（仅测试） | 纯 Kotlin/JVM 模型与规则：`Models.kt`、`EntityIds.kt`、`SettingsRules.kt`、`PlaybackRules.kt`、`SyncEnvelope.kt`，与 JS `src/core/*.mjs` 语义对齐（不引用任何 Android API） | 已编译；JUnit 21/21 通过 |
| `:app` | `app/` | `com.android.application` + Kotlin + Compose | Compose BOM、Material3、Activity Compose、Lifecycle、Media3（exoplayer/ui/session） | 手机 / 平板 / 折叠屏：Compose 自适应双栏（`NavigationBar` ↔ `NavigationRail`）、边到边、MediaController + `PlayerView` 播放页、`MediaSessionService` 前台播放服务、SharedPreferences 资料库、HTTP 内容仓库 | 已编译出 `app-debug.apk`；未安装/未实机验证 |
| `:tv` | `tv/` | `com.android.application` + Kotlin + Compose | Compose for TV（`androidx.tv:tv-foundation`、`androidx.tv:tv-material` 均 `1.0.0-alpha10`）、Media3（exoplayer/ui） | Android TV / Google TV / Fire TV：10 英尺独立首页（顶栏 首页/搜索/我的 + `TvLazyColumn`/`TvLazyRow` 内容架）、D-pad 焦点与焦点记忆（`FocusRequester` + `rememberSaveable`）、方向键播放页 | 已编译出 `tv-debug.apk`；未在 TV 模拟器或实机验证 |
| `:automotive` | `automotive/` | `com.android.application` + Kotlin + Compose | 仅 Compose（**不含 Media3/播放器**） | Android Automotive OS：`AutomotivePolicy` 安全门（仅明确驻车且非 UX 限制才允许进入视频界面；受限时不可用媒体键恢复）、极简安全提示页 | 已编译出 `automotive-debug.apk`；**政策/类别/OEM 审核前不发布**，无播放器实现 |

根工程文件：`settings.gradle.kts`、`build.gradle.kts`、`gradle.properties`、`gradle/libs.versions.toml`、`gradle/wrapper/gradle-wrapper.properties`、`.gitignore`。

## 2. 实测工具链与版本

本机（Windows 11 x64，中文工程路径）实测可用版本：

| 组件 | 实测版本 / 位置 |
| --- | --- |
| JDK | `21.0.13.1+2`（Eclipse Adoptium，本机 `C:/Users/18155/AppData/Local/AndroidAnalysis/jdk/jdk-21.0.13.1+2`） |
| Gradle | `8.9`（`.local/toolchains/gradle-8.9/bin/gradle.bat`，不提交 wrapper jar） |
| AGP / Kotlin | `8.7.3` / `2.0.21`（含 `org.jetbrains.kotlin.plugin.compose`） |
| Android SDK | `.local/toolchains/android-sdk`：`platforms/android-35`、`build-tools/35.0.0`（AGP 另自动安装 `34.0.0`）、`platform-tools`、`licenses` 已接受 |
| Gradle User Home | `.local/toolchains/gradle-home`（缓存依赖，不入库） |
| Compose / Media3 / TV | Compose BOM `2024.10.01`、`androidx.media3:1.5.1`、`androidx.tv:tv-foundation` 与 `tv-material` `1.0.0-alpha10`（Google Maven 实测存在，**`tv-material` 没有 `1.0.0-alpha11` 且对 `tv-foundation` 有严格约束 `[1.0.0-alpha10]`**） |

编译配置：`compileSdk = 35`、`targetSdk = 35`；`:app`/`:tv` `minSdk = 26`，`:automotive` `minSdk = 29`；所有模块输出 JVM 17 字节码。

中文路径适配（都是真实构建需要，不是跳过校验）：
- `settings.gradle.kts` 移除 `gradlePluginPortal()`（本机网络下该源超时，所需插件均在 `google()` + `mavenCentral()`）。
- `gradle.properties` 设 `android.overridePathCheck=true`（AGP 默认拒绝非 ASCII 工程路径；本项目无 C++ 原生源码）。
- `gradle.properties` 设 `org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=COMPAT`：JDK 21 的 `COMPAT` 使用 Windows 原生编码（zh_CN 为 GBK）写 Gradle worker `@argfile`，与 JVM 读取 `@argfile` 的原生编码一致，避免中文路径下报 `ClassNotFoundException: worker.org.gradle.process.internal.worker.GradleWorkerMain`；Kotlin/Gradle 源码仍为 UTF-8。
- 调用 Gradle 时须提供**可写的 `TEMP`/`TMP`**（否则 Kotlin 编译器 daemon 会尝试在 `C:\WINDOWS` 创建 `.alive` 文件并 `AccessDeniedException`）。

## 3. 可复现命令与实测结果

### 3.1 一键检查（推荐）

```bash
node scripts/check-android-build.cjs
```

脚本先检测 JDK 21 / Gradle 8.9 / SDK 35 / build-tools 35.0.0 是否就绪：
- **就绪**：先复制到 `.local/analysis/android-build/validation-project-*/android/` 普通文件目录（每次使用新的唯一目录，排除 `.gradle/` 与 `build/`），再在那里执行 Gradle，解析 JUnit XML，用 `aapt2 dump badging` 与 `aapt2 dump xmltree` 核验三个 APK，并复制到 `.local/analysis/android-build/apks/`（`.local/` 已 gitignore）。这样也适用于云同步盘将 Kotlin 源标成 Cloud Files reparse point 的工作区。
- **缺失**：输出 `[SKIP] 未安装 Android 工具链` 与具体缺失项，不伪装 PASS；可用 `--strict` 让 CI 在缺失时以非零码退出，用 `--check-toolchain` 仅检查工具链。

### 3.2 直接执行 Gradle（bash / Git Bash，最小环境变量）

```bash
ROOT="E:/移动云盘同步盘/GitHub项目/红果短剧"
JDK="C:/Users/18155/AppData/Local/AndroidAnalysis/jdk/jdk-21.0.13.1+2"
cd "$ROOT/clients/android"
env -i \
  PATH="/usr/bin:/bin:/c/Windows/System32:/c/Windows" \
  TEMP="$ROOT/.local/analysis/android-build/tmp" \
  TMP="$ROOT/.local/analysis/android-build/tmp" \
  JAVA_HOME="$JDK" \
  ANDROID_HOME="$ROOT/.local/toolchains/android-sdk" \
  ANDROID_SDK_ROOT="$ROOT/.local/toolchains/android-sdk" \
  GRADLE_USER_HOME="$ROOT/.local/toolchains/gradle-home" \
  "$ROOT/.local/toolchains/gradle-8.9/bin/gradle.bat" \
  --no-daemon :core:test :app:testDebugUnitTest :app:assembleDebug :tv:assembleDebug :automotive:assembleDebug --console=plain
```

服务端基地址：`:app` 与 `:tv` 通过 `-PhongguoApiBase=https://...` 覆盖 `BuildConfig.HONGGUO_API_BASE`，默认 `https://hongguo.example.invalid`（不可解析占位域名）。三段代码只接受 **HTTPS**，Manifest 均为 `usesCleartextTraffic="false"`，不提供明文回退；不要把签名播放地址写入日志或提交到仓库。
服务端点（与 `server/` 的 `AppResult` 信封一致）：`GET /api/health`、`/api/catalog/home`（仅 TV）、`/api/search?q=&page=`、`/api/series/{id}`、`/api/series/{id}/play?vid=&quality=`。若服务端尚未实现或不可达，界面显示中文错误与错误码，不伪造片单。

### 3.3 实测结果（2026-12-30）

- 最终源码副本构建：`BUILD SUCCESSFUL in 1m 13s`（119 actionable tasks 全部执行，关闭 Gradle build cache）；`:core:test` → **21 tests, 0 failures, 0 errors, 0 skipped**；`:app:testDebugUnitTest` → **6 tests, 0 failures, 0 errors, 0 skipped**。
- 同步盘原工程将 `PlayerScreen.kt` 标记为 NTFS Cloud Files reparse point，Gradle 8.9 无法快照该源文件。因此本轮将 Android 工程复制到 `.local/analysis/android-build/gradle-background-validation-20261230/` 的普通文件目录，对播放器、服务、存储、入口和测试源逐个核对 SHA-256 后构建；没有改动原件的同步属性。
- 三个 APK 均由 `aapt2 dump badging` + `aapt2 dump xmltree` 核验通过，复制到 `.local/analysis/android-build/apks/`：

| APK | 大小（字节） | SHA-256 | 包名 | 版本 | minSdk / targetSdk / compileSdk | 入口与关键组件 |
| --- | ---: | --- | --- | --- | --- | --- |
| `app-debug.apk` | 13,578,122 | `B7F0E441B1DFAC8421B89AD58E04BFA0C17524403BE7358AA56232151ED34FD3` | `com.hongguo.android` | `0.1.0-scaffold` (1) | 26 / 35 / 35 | `MainActivity`（LAUNCHER）、`PlaybackService`（mediaPlayback）；含 INTERNET、POST_NOTIFICATIONS、FOREGROUND_SERVICE_MEDIA_PLAYBACK |
| `tv-debug.apk` | 10,947,575 | `30AA32684630EDCCC2A6CBC1AF9CC561623B79D3DDEF1CA0C50D2545E3EA22CA` | `com.hongguo.tv` | `0.1.0-scaffold` (1) | 26 / 35 / 35 | `MainActivity`（LEANBACK_LAUNCHER）；含 INTERNET |
| `automotive-debug.apk` | 22,414,811 | `A9955848642A16A1FA34485C867F8DBDC9688987649D9D5CDBF1733FE582BA60` | `com.hongguo.automotive` | `0.1.0-scaffold` (1) | 29 / 35 / 35 | `MainActivity`（exported=false，无 LAUNCHER） |

- 真实编译中修复的源码/配置问题：`TvRepository.kt` 块注释中的 `/api/*` 触发 Kotlin 嵌套注释未闭合；`tv/build.gradle.kts` 显式 opt-in `ExperimentalTvMaterial3Api` / `ExperimentalTvFoundationApi`；`CoreRulesTest.kt` 中 `resumePosition` 显式 duration 用例期望值与 JS `computeResumePosition` 不一致（改为 30.0/50.0 与 24.0/25.0 两条断言）；`libs.versions.toml` 的 TV 库版本修正为已发布的 `1.0.0-alpha10`。

## 4. 各模块说明

### 4.1 `:core`（与 JS 共享核心语义对齐）

> 说明：本模块在 W1 的 JS 核心（`src/core/models.mjs`、`settings.mjs`、`playback.mjs`、`sync/protocol.mjs`）落地后已按其实现对齐；跨语言 conformance 夹具**未运行**。

- `EntityIds`：`series:<seriesId>:episode:<vid>`（`episodeKey`/`progressEntityId`）、`series:<seriesId>:resume`、`library:<seriesId>`、`watch:<seriesId>:<vid>`、`settings:user`、`device:<deviceId>`、`download:<owner>:<taskId>`，与 `src/core/models.mjs` 字符串格式一致。
- `SettingsRules`：`DEFAULT_SETTINGS`、`SYNCABLE_KEYS`（`locale`、`theme`、`playback.autoNext`、`playback.defaultQuality`、`playback.volume`、`downloads.quality`、`notifications.enabled`）、`DEVICE_LOCAL_KEYS`（`proxy`、`downloadDirectory`、`windowBounds`、`closeToTray`、`gpuSafeMode`、`zoomFactor`、`trayEnabled`、`deviceLocal`）、`validatePatch`、`applyPatch`、`pickSyncable`。归一化与 JS 一致：`theme`/`quality` 去空白转小写、`volume` 限 0..1 并四舍五入到 3 位小数、`locale` 按 BCP-47 风格归一化；补丁中嵌套字段优先于扁平点分键；设备本地字段不进入同步载荷。
- `PlaybackRules`：`pickNextEpisode`（按 `vidIndex` 排序，并列按 `vid`、再按原顺序；`autoNext=false` 返回 `null`）、`resumePosition` / `computeResumePosition`（无进度或 `completed` → 0；时长已知时裁剪到 `[0, duration-1]`，时长未知时仅保证非负；四舍五入到 0.1 秒——与 `src/core/playback.mjs` 一致）；另含 `pickPreviousEpisode`。
- `SyncEnvelope`：`validateChange`、`normalizeUpdatedAt`、`compareOps` 总排序 `(updatedAt, deviceId, opId)`、`parseEntityId` 对齐 `src/core/sync/protocol.mjs` 的基础规则（错误码如 `OP_ID_INVALID`、`ENTITY_ID_MISMATCH`）。**仅覆盖信封与排序**：完整冲突合并（逐字段合并、观看/进度代际与墓碑、`resetGeneration`/意图优先级、下载元数据 owner 等）与协议协商（N/N-1）尚未移植，后续必须以 JS `src/core/sync/conflict.mjs` 与 conformance 夹具为准逐条补齐并加测试；在此之前不得声称 HongGuo Sync 可用（P10）。
- 测试 `core/src/test/kotlin/com/hongguo/core/CoreRulesTest.kt`（JUnit4）覆盖 EntityIds / Settings / Playback / 信封校验与排序，**已在本机真实运行：21/21 通过**。

### 4.2 `:app`（手机 / 平板 / 折叠屏）

- **自适应布局**（`MainActivity.kt`）：单 Activity + Compose；`BoxWithConstraints` 以 `maxWidth >= 600.dp` 区分：窄屏 `Scaffold` + `NavigationBar` 底部导航，宽屏（平板、折叠屏展开）`NavigationRail` 双栏；触控目标 `heightIn(min = 48.dp)`，关键控件带 `contentDescription`；当前页签、打开的剧集、正在播放的剧集/分集通过 `rememberSaveable` 跨配置变化/折叠/进程重建保持。`enableEdgeToEdge()` 全面屏，Manifest 声明 `resizeableActivity="true"` 与 `configChanges` 支持分屏与折叠态。
- **主题**（`ui/theme/Theme.kt`）：RED CINEMA token（`#C8383D` 强调色、浅暖灰画布 `#FAF9F7`、深炭画布 `#121110` 等）映射到 Material3 `lightColorScheme`/`darkColorScheme`。
- **权限与清单**：`INTERNET`、`POST_NOTIFICATIONS`（Android 13+ 启动时请求，拒绝不阻断本地功能）、`FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_MEDIA_PLAYBACK`、`WAKE_LOCK`；`PlaybackService` 声明 `android:foregroundServiceType="mediaPlayback"` 与 `androidx.media3.session.MediaSessionService` intent-filter；`usesCleartextTraffic="false"`；`backup_rules.xml` / `data_extraction_rules.xml` 排除本机资料库存储。
- **播放**（`player/PlayerScreen.kt`、`playback/PlaybackService.kt`）：播放页用 `SessionToken` 异步连接服务，经 Media3 `MediaController` + `AndroidView(PlayerView)` 控制唯一 ExoPlayer；页面与服务共享 `LibraryStore`，服务每 5 秒及暂停/结束/销毁时保存进度，播放页按 `:core` `PlaybackRules.resumePosition()` 续播，完成集从头开始。进度写入只接受与 `mediaId` 一致的分集身份，MediaItem extras 只带非敏感剧/集 ID 和序号，不含媒体 URL。显式离开页面先保存一次再释放 controller future，MediaSession 可继续后台播放。系统会话只有当前单集，不提供下一首/上一首分集队列；App 内集切换仍可用。**尚未实机验收**通知栏/锁屏/耳机/蓝牙控制、后台生命周期与真实分集播放；元数据、身份和续播规则有 JVM 测试，但不等同设备验收。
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

## 5. 检查脚本

```bash
node scripts/check-native-android.cjs   # 静态结构与文本断言（不是编译）
node scripts/check-android-build.cjs    # 真实工具链构建 + JUnit + aapt2 APK 核验
```

- `check-native-android.cjs` 只做静态结构与文本断言：文件存在性、XML 可被 `@xmldom/xmldom` 解析、Manifest 权限/组件/特性、`libs.versions.toml` 别名与 `libs.*` 引用一致、Kotlin 关键符号与禁用词、README 披露语句。**通过它不代表已编译、已安装或可运行；未编译前不要把它当作构建证据**。脚本会排除 `.gradle/` 与各模块 `build/` 生成目录。
- `check-android-build.cjs` 是真实构建门禁：工具链就绪时执行 Gradle 并核验 APK；未安装工具链时明确跳过，不伪装 PASS。

## 6. 仍未验证清单（不得声称已实机验收或正式支持）

- [x] 联网后首次 Gradle 同步与依赖解析：`libs.versions.toml` 全部版本已在 Google Maven 实测可解析（含 TV alpha 版本与 Media3 1.5.1）。
- [x] `:core:test` 21/21 通过；三个模块 `assembleDebug` 成功；`aapt2` 核验包名/版本/SDK/权限/组件。
- [x] Android app `:app:testDebugUnitTest` 覆盖媒体会话元数据、本机进度续播和集身份门控规则；播放 UI 已连接 `PlaybackService` 的 MediaSession（未做设备验证）。
- [ ] 跨语言 conformance 夹具比对（Kotlin `:core` vs JS `src/core`）**未运行**；完整冲突合并与协议协商尚未移植，不得声称 HongGuo Sync 可用。
- [ ] 真机或模拟器安装与启动：未执行 `adb install`，未验证折叠展开/旋转/分屏状态保持、48dp 触控目标与 TalkBack 语义、深浅色主题。
- [ ] 真实分集播放：未连真实上游服务端，H.264/AAC 的 HLS 或 MP4 解码、ByteVC2 不支持提示、断网/过期地址错误文案、播放结束自动连播均未验收。
- [ ] 后台播放设备验收：Android 13+ `POST_NOTIFICATIONS` 授权与拒绝两种路径、通知栏/锁屏/耳机/蓝牙播放/暂停/seek、`onTaskRemoved` 行为及厂商省电策略；系统媒体队列的分集上一首/下一首目前未实现，当前无设备/模拟器，尚无运行证据。
- [ ] 下载：SAF 目录授权与持久 URI 权限、前台服务下载队列、暂停/恢复/重试/空间不足（本轮**未实现**，只有 `DownloadStatus` 枚举与说明）。
- [ ] TV 模拟器/实机：D-pad 全流程、焦点不丢失、内容架滚动、长时间播放、Fire TV 遥控器差异、320×180 真实 Banner 与商店上架要求。
- [ ] AAOS：OEM 模拟器/实机驻车↔行驶切换、UX 限制激活瞬间暂停（接入播放器后）、媒体键不能恢复、真实 `DrivingStateSource` 接入、政策/类别/OEM 审核结论记录到矩阵。
- [ ] release 构建与发布签名：目前仅有 debug 签名 APK，未配置 keystore、未做 R8/资源收缩、未做上架合规检查。
- [ ] 凭据与安全：如后续加入登录，只允许 Android Keystore/加密存储，拒绝明文回退；继续禁止日志输出签名播放地址。

## 7. 与仓库其他部分的关系

- 不修改 `src/`、`server/`、`web/`、`main.js`、`preload.js` 或桌面 Electron 代码；本目录不被桌面构建引用。
- 共享语义以 `.local/analysis/wave1/CONTRACTS.md`、`docs/cross-platform-architecture.md`、`docs/platform-roadmap.md`（P3/P5/P7）、`docs/platform-support-matrix.md` 为准；如与 JS 实现出现分歧，以 JS 实现 + conformance 夹具为准修正 Kotlin 侧。
