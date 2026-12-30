# 红果短剧 6.56 发行回执：跨平台实施 Wave 1

更新日期：2026-12-30（北京时间）。
状态：**Windows x64 正式版 v6.56 已发布**（2026-12-30 00:30 UTC / 08:30 北京时间），6.55→6.56 真实应用内更新已验证；**其他平台真实工件以预发布 `v6.56-beta.2` 发布**（跨平台候选包，不构成正式支持）。冻结源码 `a37c5186ea5505cdde096d80137eeae504ce2a98`。

## 公开资产与更新链路

### 正式版 v6.56（Windows x64，latest）

| 文件 | 大小（字节） | SHA-256 |
| --- | --- | --- |
| `hongguo-downloader-6.56-win-x64-setup.exe` | 157,217,203 | `e0fd9119b1b3f23cc70696a40c93b96c42c3d1aa830f204d18f65095c753e1c6` |
| `latest.yml` | 455 | `ff54cc044524d0f1f29610e6afa499987d4f3a8414e7b1ed5114510a7467e208` |

- `latest.yml`：`version: 6.56.0`，`sha2` 与上述安装器一致；6.55 及更早 Windows 用户通过应用内更新检查可发现并升级到 6.56。
- 发布链路：标签 Test `52548269755` 成功 → Windows x64 release candidate `52548269727` 成功 → 受控发布 `52646260986` 成功 → README 同步 `52646371328` 成功 → **Verify live Windows update `52646741512`（v6.55→v6.56）成功**（旧版显示更新提示、下载校验、安装重启、隔离资料保留）。
- `previousRelease` 为真实上一正式版 `6.55.0`（SHA-256 `a59221d77c6bade6fa949db7b30ef3b1b1e31a3e7d9ca10051988808d4d8fb44`）；下一轮 bump 到 `6.57.0` 时必须把 `previousRelease` 改为 `6.56.0` 及上述 SHA-256。
- 发布前修复 1 条 CodeQL 安全告警：`js/stack-trace-exposure`（`server/app.mjs` 未预期异常回传改为通用信封，提交 `079d768`）；开放 Issue/PR、Dependabot/Secret scanning 告警均为 0。

### 跨平台候选预发布 `v6.56-beta.2`（非 latest、非正式支持）

| 文件 | 大小（字节） | SHA-256 | 证据与限制 |
| --- | --- | --- | --- |
| `hongguo-downloader-6.56-linux-x86_64.AppImage` | 129,139,276 | `88623dc79deee0ba7ca60ff0c7068a9d30af557f9fe62dbf653ae6deaabc7010` | CI `52548201661` 构建；AppImage 未单独启动 |
| `hongguo-downloader-6.56-linux-amd64.deb` | 103,973,304 | `8fa123d27bc28040f4b52b8488ae9ceda89d1e96cd87d968d6d6dae734344922` | CI 安装 deb 后 `/usr/bin/hongguo` 启动并显示「红果短剧」主窗口；未播放/下载/迁移 |
| `hongguo-web-6.56-pwa.zip` | 183,606 | `52d753f1266529ab827e050b9a4c6df0d9a0df860b20aac9a078927e8a7cbc37` | 无头 Chromium 真实 MP4 解码、播放推进与进度落盘；未多浏览器/真实上游 |
| `hongguo-server-6.56-docker-image.tar.gz` | 71,442,506 | `463df86411efb3fc3603b43a9c84edb51527aded0484b64796028e6c332305a1` | CI 构建镜像并 `docker save`；容器 `/api/health` 通过；未部署 NAS |
| `hongguo-android-6.56-app-debug.apk` | 13,560,862 | `150fb4c22359f89e9be773816221990ca631d5a59c98cca71998f62fd9f3fc85` | `:core:test` 21/21 + aapt2；debug 签名、未 adb 安装/真机 |
| `hongguo-android-6.56-tv-debug.apk` | 10,947,575 | `30aa32684630edccc2a6cbc1af9cc561623b79d3ddef1ca0c50d2545e3ea22ca` | LEANBACK_LAUNCHER + aapt2；未真机/遥控器 |
| `hongguo-android-6.56-automotive-debug.apk` | 22,414,811 | `a9955848642a16a1fa34485c867f8dbdc9688987649d9d5cdbf1733fe582ba60` | 驻车安全占位、`exported=false`、无播放器；未真机 |

- **无二进制发布的平台**：macOS（Intel/Apple Silicon）、iOS/iPadOS、tvOS、HarmonyOS NEXT；本机无 Xcode/Swift/DevEco，未编译、未签名、未上架、未真机，仅源码与 22 项静态契约门禁；智能手表明确不开发。

## 本轮实施范围（Wave 1）

- **共享核心**：`src/core/{models,library,playback,downloads,settings,search,update-policy,logging,capabilities,result,version}.mjs` 与 `src/core/sync/{protocol,conflict,client-engine}.mjs`；纯 ESM、无 Node/浏览器全局。
- **服务契约与 Electron 适配**：`src/platform/contracts/{services,ports}.mjs`、`src/platform/electron/{mapping,electron-bridge,index}.mjs`、`src/services/app-services.mjs`；31 个服务方法中 27 个映射真实 `electronAPI`。未改 `preload.js`、`main.js`、`src/main.jsx`、`App.jsx`，未接入现有桌面界面。
- **无头服务端 + 容器**：`server/app.mjs`、`server/index.mjs`、`server/content/*`、`server/sync/index.mjs`；`Dockerfile`、`docker-compose.yml`、`.dockerignore`、`docs/docker-nas-deployment.md`。
- **Web / PWA**：`web/**`（React 19 + Vite 8，无新依赖）；`scripts/check-web-acceptance.mjs`；`package.json` 新增 `build:web`/`dev:web`/`start:server`。
- **原生工程**：`clients/android/**`（`:core`/`:app`/`:tv`/`:automotive`，已真实编译 debug APK）、`clients/apple/**`、`clients/harmony/**`（源码与静态契约门禁）、`clients/README.md`；`scripts/check-android-build.cjs`、`scripts/check-native-{android,apple-harmony}.cjs`。
- **桌面扩展与 CI**：`package.json` 新增 `build:linux`/`build:linux:dir` 与 `build.linux`（AppImage/deb x64，不含 FFmpeg）；`.github/workflows/platform-artifacts.yml`；`docs/linux-desktop-build.md`。
- **一致性夹具**：`conformance/sync/*.json`（JS 参考实现消费；原生 Kotlin/Swift/ArkTS 未消费）。

## 同提交 CI 与验收证据

| 证据 | 运行 / 位置 | 实测结果 |
| --- | --- | --- |
| main Test | `52548201570`（提交 `a37c518`） | 成功：既有单元测试 + 138 项平台检查、边界守卫 97 文件/38 冻结/0 新增违规/26 规则用例 |
| Platform artifacts | `52548201661` | 全绿：Web 真实 MP4 验收、Docker 镜像与健康检查并导出镜像 tarball、Linux AppImage/deb 构建与 deb 安装启动、macOS 静态配置 13/13 |
| 标签 Test / Windows 候选 | `52548269755` / `52548269727` | 成功（修复 Windows CRLF 检出下 `check-native-android` 后；v6.56 冻结于 `a37c518`） |
| 受控发布 / README 同步 / 在线更新 | `52646260986` / `52646371328` / `52646741512` | 全部成功；6.55→6.56 应用内更新提示、下载校验、安装重启与资料保留验证通过 |
| Android 真实编译 | 本机 `.local/toolchains/`、`scripts/check-android-build.cjs` | JDK 21.0.13.1 + Gradle 8.9 + SDK 35：`:core:test` 21/21，3 个 debug APK aapt2 校验 |
| Apple / HarmonyOS 静态门禁 | `scripts/check-native-apple-harmony.cjs` | 22 项（动态比对 `src/core` 与 `conformance/sync`），XCTest 34 用例 |

- 新增自动化汇总：共享核心 84、同步核心 43、服务契约 40、服务端 28、Web 单元 70、同步 e2e 17（合计 282 项）；Android `:core:test` 21、Web 真实解码验收、Linux 安装启动冒烟、容器健康检查。

## 未验证与限制（不因发布而消失）

- **Android**：3 个 APK 为 debug 签名，未 `adb install`、未真机/模拟器运行、未真实上游播放验收、无 release 签名与商店上架；`AutomotivePolicy` 无 JVM 单测，TV Banner 为占位；原生端未消费 conformance 夹具。
- **Linux**：仅 Ubuntu x64 CI 安装 deb 并启动主窗口；未做播放/下载/迁移/更新、Wayland/X11 交互、托盘、密钥环、FFmpeg 验证；AppImage 未单独启动；Debian/Fedora/Arch 未开始。
- **Web / PWA**：仅真实 MP4 自动化验收，未真实浏览器矩阵/手机人工验收、无真实上游内容、无本地下载、未接 Sync、HLS 仅原生支持。
- **Docker / NAS**：容器镜像与健康检查通过，但无服务端下载/转码、无内置 TLS/限流/多用户隔离，未部署 NAS 或镜像仓库。
- **macOS / Apple / HarmonyOS**：未编译、未签名、未公证、未上架、未真机；仅源码与静态契约门禁。
- **HongGuo Sync**：JS 参考实现与 60 项测试通过，但未接入任何客户端界面；桌面 `sync.status` 仍为不可用（`P10_NOT_WIRED`）；`activeWindowMs` 仅保留配置，墓碑按「180 天 + 全部未撤销设备确认」回收。
- **Windows**：运行时逻辑、数据格式与更新链路与 6.55 相同；既有缺口保持（无安装版逐集实播、整集连播、声音输出、真机人工拖动、Windows 10 独立实机验收）；仅 ByteVC2 分集不支持；上游搜索在本机返回 HTTP 444，真实内容/媒体未在本机验证。

## 后续

Android 真机/模拟器、Linux 真实桌面、Web 多浏览器矩阵、macOS/iOS/HarmonyOS 对应构建环境具备后，按 [platform-support-matrix.md](platform-support-matrix.md) 逐级升级阶段并登记证据；`v6.56-beta.2` 的候选资产届时可替换为对应平台的正式包。
