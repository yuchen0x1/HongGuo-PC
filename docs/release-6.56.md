# 红果短剧 6.56 发行回执：跨平台实施 Wave 1（未发布）

更新日期：2026-12-29（北京时间）。
状态：**源码与跨平台构建/自动化验收已完成并推送至 main；按用户明确要求不发布新版本、不生成 6.56 Release**；当前公开正式版仍为 6.55（`v6.55`），公开安装器与 `latest.yml` 未改动。此前指向失败提交的未发布 `v6.56` 标签已删除，未移动任何历史发布标签。

## 发布状态与更新链路

- **未发布**：未触发 `publish-windows-release.yml`，无 `v6.56` GitHub Release，无 6.56 Windows 安装器，无 6.55→6.56 应用内更新提示。用户下载到的仍是 6.55。
- main 源码版本为 `6.56.0`（`package.json`、`package-lock.json`、`src/core/version.mjs`），`previousRelease` 已指向真实上一正式版 `6.55.0`（SHA-256 `a59221d77c6bade6fa949db7b30ef3b1b1e31a3e7d9ca10051988808d4d8fb44`）。若未来决定发布，需先按当时最新提交重新打 `v6.56` 标签，并完整执行 Test、Windows 候选、受控发布与真实应用内更新验收；下一轮 bump 到 `6.57.0` 时再把 `previousRelease` 改为 6.56.0 与届时公开安装器 SHA-256。
- 更新说明 `docs/releases/release-notes.md` 保留 `## 6.56 · 2026-12-28` 段落，供后续发布抽取；不得现在对外宣称 6.56 已发布。

## 本轮实施范围（Wave 1，已在 main）

- **共享核心**：`src/core/{models,library,playback,downloads,settings,search,update-policy,logging,capabilities,result,version}.mjs` 与 `src/core/sync/{protocol,conflict,client-engine}.mjs`；纯 ESM、无 Node/浏览器全局。
- **服务契约与 Electron 适配**：`src/platform/contracts/{services,ports}.mjs`、`src/platform/electron/{mapping,electron-bridge,index}.mjs`、`src/services/app-services.mjs`；31 个服务方法中 27 个映射真实 `electronAPI`。未改 `preload.js`、`main.js`、`src/main.jsx`、`App.jsx`，未接入现有桌面界面。
- **无头服务端 + 容器**：`server/app.mjs`、`server/index.mjs`、`server/content/*`、`server/sync/index.mjs`；`Dockerfile`、`docker-compose.yml`、`.dockerignore`、`docs/docker-nas-deployment.md`。
- **Web / PWA**：`web/**`（React 19 + Vite 8，无新依赖）；`scripts/check-web-acceptance.mjs`；`package.json` 新增 `build:web`/`dev:web`/`start:server`。
- **原生工程**：`clients/android/**`（`:core`/`:app`/`:tv`/`:automotive`，已真实编译 debug APK）、`clients/apple/**`、`clients/harmony/**`（源码与静态契约门禁）、`clients/README.md`；`scripts/check-android-build.cjs`、`scripts/check-native-{android,apple-harmony}.cjs`。
- **桌面扩展与 CI**：`package.json` 新增 `build:linux`/`build:linux:dir` 与 `build.linux`（AppImage/deb x64，不含 FFmpeg）；`.github/workflows/platform-artifacts.yml`；`docs/linux-desktop-build.md`。
- **一致性夹具**：`conformance/sync/*.json`（JS 参考实现消费；原生 Kotlin/Swift/ArkTS 未消费）。

## 同提交 CI 与真实构建/验收证据

| 证据 | 运行 / 位置 | 实测结果 |
| --- | --- | --- |
| main 全量 Test | `52544423984`（提交 `0f2a8bc`） | 成功：既有单元测试 + **138 项平台检查**（含边界守卫 97 文件/38 冻结/0 新增违规/26 规则用例）、生产依赖审计、React 构建 |
| Platform artifacts | `52544424020`（同一提交） | **全绿**：`web-and-docker`、`linux-desktop`、`macos-desktop` 三个 job 均成功 |
| Web 真实解码验收 | `scripts/check-web-acceptance.mjs` @ CI `52544424020`、本机 | ffmpeg 生成 320x180 H.264/AAC 2.00s MP4；无头 Chromium 加载构建产物 `dist-web`，真实解码、`video.play()` 推进至 0.56s、localStorage 进度落盘、标题渲染 |
| Docker / NAS 服务端 | CI `52544424020` `web-and-docker` | 构建 `hongguo-server:ci` 镜像并启动容器，`/api/health` 返回 `ok:true`、`status:"ok"`（第 2 次探测）；镜像未推送仓库 |
| Linux 桌面 | CI `52544424020` `linux-desktop` | 构建 AppImage + deb x64 并上传为 artifact；安装 `dist/*.deb` 后 `/usr/bin/hongguo` 在 Xvfb 启动，`xdotool` 观测到「红果短剧」主窗口（第 4 次探测） |
| macOS 静态配置 | CI `52544424020` `macos-desktop`（Ubuntu runner） | 13/13 项静态桌面配置检查通过；真实 macOS 打包仅在手动 `build_macos` 触发，未执行 |
| Android 系真实编译 | 本机 `.local/toolchains/`、`scripts/check-android-build.cjs` | JDK 21.0.13.1 + Gradle 8.9 + SDK 35：`:core:test` **21/21 JUnit**；`app-debug.apk` 13,560,862 B、`tv-debug.apk` 10,947,575 B、`automotive-debug.apk` 22,414,811 B，均经 `aapt2 dump badging/xmltree` 核验；APK 仅在 `.local/analysis/android-build/apks/` |
| Apple / HarmonyOS 静态门禁 | `scripts/check-native-apple-harmony.cjs` | 22 项（动态比对 `src/core` 与 `conformance/sync`），XCTest 34 用例；修复 7 处跨语言契约不一致 |

- 新增自动化汇总：共享核心 84、同步核心 43、服务契约 40、服务端 28、Web 单元 70、同步 e2e 17（合计 282 项）；Android `:core:test` 21 项、Android 静态检查 54 文件、Apple/Harmony 静态 22 项、Web 真实解码验收 1 项、Linux 安装启动冒烟 1 项、容器健康检查 1 项。
- 边界守卫：`97 files scanned, 38 frozen legacy, 0 new/modified violations, 26 rule tests`；`scripts/platform-boundary-baseline.json` 未改。
- 本机集成冒烟：服务端真实 HTTP 健康检查、静态托管、同步注册（含 setupKey 正反例）/推送/拉取/401、路径穿越防护通过；本机官方上游搜索返回 HTTP 444，真实内容与媒体未验证。

## 未验证与限制（不因构建通过而消失）

- **未发布**：6.56 没有对外 Release、没有公开安装包；用户仍使用 6.55，旧版不会收到 6.56 更新提示。
- **Android**：3 个 APK 为 debug 签名，只在本机编译并 `aapt2` 核验；**未 `adb install`、未真机/模拟器运行、未真实上游播放验收、无 release 签名与商店上架**；`AutomotivePolicy` 无 JVM 单测，TV Banner 为占位；原生端未消费 conformance 夹具。
- **Linux**：仅 Ubuntu x64 CI 安装 deb 并启动主窗口；未做播放/下载/迁移/更新、Wayland/X11 交互、托盘、密钥环、FFmpeg 验证；AppImage 未单独启动；Debian/Fedora/Arch 未开始。
- **Web / PWA**：真实 MP4 解码与进度落盘通过，但未在真实浏览器矩阵、真实手机宽度人工验收；无本地下载、未接 Sync、HLS 仅限浏览器原生 HLS、无真实上游内容。
- **Docker / NAS**：容器镜像与健康检查通过，但无服务端下载/转码、无内置 TLS/限流/多用户隔离，未部署 NAS 或镜像仓库。
- **macOS / Apple / HarmonyOS**：无 Xcode/Swift/DevEco，未编译、未签名、未公证、未上架、未真机；仅源码与 22 项静态契约门禁。
- **HongGuo Sync**：JS 参考实现与 60 项测试通过，但未接入任何客户端界面；桌面 `sync.status` 仍为不可用（`P10_NOT_WIRED`）；`activeWindowMs` 仅保留配置，墓碑按「180 天 + 全部未撤销设备确认」回收。
- **Windows**：运行时逻辑、数据格式与更新链路与 6.55 相同；既有缺口保持（无安装版逐集实播、整集连播、声音输出、真机人工拖动、Windows 10 独立实机验收）；仅 ByteVC2 分集不支持。

## 后续决策点

1. 是否要在补齐真机/真实上游播放验收前，仍单独发布 Windows 6.56（保持旧版收到更新提示）；若发布，须重新打 `v6.56` 标签并跑完整 Test、Windows 候选、受控发布与 6.55→6.56 应用内更新验证。
2. Android 真机/模拟器、Linux 真实桌面、Web 多浏览器矩阵、macOS/iOS/HarmonyOS 对应构建环境具备后，按 [platform-support-matrix.md](platform-support-matrix.md) 逐级升级阶段并登记证据。
