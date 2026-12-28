# 红果短剧 6.56 发行回执：跨平台实施 Wave 1

更新日期：2026-12-28（北京时间）。
状态：**候选开发完成，待同提交 CI、Windows 候选与受控发布**（发布完成后回填提交/运行编号/资产指纹）。

## 发布资产与更新链路

- 公开资产计划严格为 `hongguo-downloader-6.56-win-x64-setup.exe` 与 `latest.yml`；Windows 桌面运行时逻辑与 6.55 相同（仅版本号、Linux 配置、Web/服务端/核心代码进入仓库），EXE 仍未签名。
- 版本配置：`package.json`/`package-lock.json` 为 `6.56.0`；`previousRelease` 更新为真实上一正式版 `6.55.0`（SHA-256 `a59221d77c6bade6fa949db7b30ef3b1b1e31a3e7d9ca10051988808d4d8fb44`）。
- 发布说明取自 `docs/releases/release-notes.md` 的 `## 6.56 · 2026-12-28`，经 `scripts/release-notes.cjs v6.56` 抽取；README 由既有发布后工作流同步。
- 历史标签、安装器与旧客户端 `latest.yml` 全部保留；`v6.57` 的 `previousRelease` 基线应为 6.56.0 及本次实测 SHA-256（发布后回填）。

## 本轮实施范围（Wave 1）

- **共享核心**：`src/core/{models,library,playback,downloads,settings,search,update-policy,logging,capabilities,result,version}.mjs` 与 `src/core/sync/{protocol,conflict,client-engine}.mjs`；纯 ESM、无 Node/浏览器全局。
- **服务契约与 Electron 适配**：`src/platform/contracts/{services,ports}.mjs`、`src/platform/electron/{mapping,electron-bridge,index}.mjs`、`src/services/app-services.mjs`；31 个服务方法中 27 个映射真实 `electronAPI`，4 个由服务层/未映射处理。未改 `preload.js`、`main.js`、`src/main.jsx`、`App.jsx`。
- **无头服务端**：`server/app.mjs`、`server/index.mjs`、`server/content/*`、`server/sync/index.mjs`；静态托管、内容 API、同步 `/api/sync/*`、安全头与日志脱敏；`Dockerfile`、`docker-compose.yml`、`.dockerignore` 与 `docs/docker-nas-deployment.md`。
- **Web / PWA**：`web/**`（React 19 + Vite 8，无新依赖）；`package.json` 新增 `build:web`/`dev:web`；`web/public/{manifest.webmanifest,sw.js,icons/*}`。
- **原生源码脚手架**：`clients/android/**`（`core`/`app`/`tv`/`automotive`）、`clients/apple/**`（`HongGuoCore`/`Apps/iOS`/`Apps/tvOS`）、`clients/harmony/**`（NEXT ArkTS/ArkUI）；仅源码，未编译。
- **桌面扩展**：`package.json` 新增 `build:linux`/`build:linux:dir` 与 `build.linux`（AppImage/deb x64，不内置 FFmpeg）；新工作流 `.github/workflows/platform-artifacts.yml`（Web+Docker、Linux 候选、macOS 手动未签名）；`docs/linux-desktop-build.md`。
- **一致性夹具**：`conformance/sync/*.json` 与 `conformance/README.md`（JS 参考实现消费；原生端尚未消费）。

## 本机验证（提交前）

- 新增自动化测试全部通过：共享核心 84、同步核心 43、服务契约 40、无头服务端 28、Web 单元 70、同步端到端 17（合计 282 项）。
- 检查脚本：`check-platform-core`、`-services`、`-server`、`-web`（49 项静态/构建检查）、`-sync`（60 项）、`-desktop-config`（13 项）、`check-native-android`、`check-native-apple-harmony` 全部 PASS；`check-workflow-governance` 8/8；`check-release-version` 9025 组版本通过；`check-windows-installer --config`、`check-macos`、`check-repository-hygiene` 通过。
- 平台检查由 129 项增至 137 项；`npm test` 既有 840 项单元测试列表未改动。
- 边界守卫：`97 files scanned, 38 frozen legacy, 0 new/modified violations, 26 rule tests`；`scripts/platform-boundary-baseline.json` 未改。
- 本机集成冒烟：`npm run build:web` 生成 `dist-web`；`server/app.mjs` 托管 Web 产物并返回 CSP/缓存头；同步 `/api/sync/health`、注册（含 setupKey 正反例）、推送、拉取、错误令牌 401 正常；`/api/../package.json` 不泄露文件。
- 上游内容：本机官方搜索接口返回 HTTP 444，服务端按 `UPSTREAM_ERROR` 信封返回；真实内容/播放未验证。

## 未验证与限制（不因 CI 通过而消失）

- **Docker**：本机无 Docker，镜像未构建/运行；待 `platform-artifacts` 的 `web-and-docker` job 验证（Alpine `npm ci`、构建上下文、健康检查）。
- **Linux**：`electron-builder --linux` 未在本机运行（Windows 主机无 Linux 目标能力）；AppImage/deb 未在真实发行版安装运行；未内置 FFmpeg、Wayland/托盘/libsecret/自动更新未验证，非正式支持。
- **macOS**：未构建、未签名、未公证；仅在手动触发工作流时尝试宿主架构未签名包；非正式支持。
- **原生客户端**：无 Android SDK/Gradle/Xcode/DevEco，无任何编译或真机证据；仅静态结构检查；依赖版本需联网构建时核对。
- **Web**：未在真实浏览器/手机矩阵人工验收；未用真实可解码媒体完成 `<video>` 播放与续播端到端验证；Electron Chromium 冒烟不等同浏览器验收；无本地下载、未接入 Sync。
- **Sync**：单命名空间单用户进程内原型，无 TLS/限流/多用户隔离；未接入桌面/Web/原生；`activeWindowMs` 仅保留配置，活跃设备按“未撤销设备”处理，避免按最后在线时间静默回收；原生端仅移植排序/设置/播放原语，未消费完整冲突夹具。
- **Windows**：既有验收缺口保持（6.56 未新做安装版逐集实播、整集连播、Windows 10 独立实机验收等）。
- 本机未执行完整 `npm test`；全量门禁以同提交 CI 为准。

## 待回填（发布后）

- [ ] 实施提交 SHA、标签 `v6.56` 冻结 SHA。
- [ ] Test 运行与 Windows 候选运行编号、测试/检查计数、安装器载荷与升级结果。
- [ ] 受控发布运行编号、公开 `latest.yml` 与安装器大小/SHA-256、发布时间。
- [ ] README 同步提交、6.55→6.56 应用内更新验证运行编号。
- [ ] `platform-artifacts` 运行结果（Web/Docker/Linux；macOS 手动触发记录）。
