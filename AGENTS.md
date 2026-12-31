# 红果短剧项目规则

## 本地工作目录

- 临时开发、分析、测试及备份资料统一放在当前项目内，不得在项目同级新建 `HongGuo-PC-*` 等分散目录。
- 必要的并行 Git 工作树放在 `.local/worktrees/`，临时分析放在 `.local/analysis/`，备份归档放在 `backups/`，构建与验收产物沿用项目内已有目录；本地资料不得进入公开发行资产。
- 任务结束后整理临时工作树。清理前保全独有提交、未提交修改、未跟踪文件及被忽略的有效资料，并验证备份；使用 Git 正规移除工作树。目录联接只移除链接本身，不得递归删除共享目标。

## 跨平台定位与 S3 约束

- 长期定位为多平台产品（HongGuo / 红果短剧），不再定位为单一 Windows 软件；桌面端保留 Electron 基础。智能手表明确不开发，不纳入路线图或支持矩阵。
- 纳入路线图的平台：Windows 10/11；Linux（Ubuntu、Debian、Fedora、Arch Linux 等适配发行版）；macOS（Intel、Apple Silicon）；Android 手机/平板/折叠屏；iPhone/iPad；HarmonyOS（按系统版本与开发能力评估）；Android TV、Google TV、Apple TV、Amazon Fire TV；Android Automotive OS；Web 浏览器/PWA；Docker/NAS 私有部署。
- 当前正式支持平台只有 Windows x64（Windows 10/11 共用安装包；6.57 为当前正式版，2026-12-30 发布、6.56→6.57 应用内更新验证通过；跨平台候选工件仍以预发布 `v6.56-beta.2` 提供，发布状态以回执为准）；v6.54 冻结候选失败未发布、标签不移动；源码已整合 S2.1/S2.2、平台规划与 S3 边界守卫。2026-12-29 Wave 1 已形成共享核心、服务契约/Electron 适配器（未接入 UI）、Sync JS 参考实现、无头服务端+Docker 镜像（CI 健康检查通过）、Web/PWA 构建（CI 真实 MP4 解码播放验收）、Linux AppImage/deb（CI 安装启动主窗口）、Android 3 个 debug APK（本机编译+21 JUnit+aapt2 校验）、Apple/HarmonyOS 源码与 22 项静态契约门禁、macOS 构建配置；**这些构建/自动化证据均不构成其他平台正式支持或真机可用**。矩阵状态以证据为准。`docs/platform-support-matrix.md` 是状态单一来源；严格按“未开始/开发中/可构建/可安装/基础功能通过/完整验收/正式支持”记录证据。共享工件/CI不是Win10实机安装、启动、播放、下载或迁移通过；缺证据项必须标“未单独验证”。
- 开发顺序以 `docs/platform-roadmap.md` 的 P0–P10 为准：P0 Windows 稳定与核心接口 → P1 Linux → P2 macOS → P3 Android 手机/平板/折叠屏 → P4 iOS/iPadOS → P5 电视 → P6 HarmonyOS → P7 Android Automotive → P8 Web/PWA → P9 Docker/NAS → P10 HongGuo Sync 与统一生态。Wave 1 按用户明确要求并行启动全部工作流，但各平台仍须按阶段门与证据升级，不得越级宣称或把源码脚手架写成可用客户端。
- 统一产品体验：产品名称、品牌视觉、版本体系（统一产品 SemVer，如 7.0.0；平台构建号可不同）、账号体系边界、内容数据模型、收藏追剧规则、播放记录格式、设置语义、同步协议、错误码/日志、更新公告；UI 必须按设备适配（桌面工作台/移动/平板自适应/TV 10 英尺/车载安全/浏览器），不得把桌面 UI 原样搬走，也不得强行让所有平台使用同一 UI 框架。
- 架构边界：共享核心承载内容/剧集模型、来源规则、播放与观看记录、收藏追剧、下载任务协议、设置、搜索、更新策略、账号与认证协议、多设备同步协议、错误码与日志；平台适配层负责文件系统、网络代理、媒体播放器、后台任务、通知、权限、投屏、窗口管理、更新安装、系统媒体控制。**Electron 的 Node.js API、IPC、preload、`window.electronAPI` 不是共享接口**，只能存在于 Electron 适配层（`src/platform/electron/` 或现有主进程/preload 边界）。详细设计与技术选型评估见 `docs/cross-platform-architecture.md`。
- S3（Windows 全页面重构）所有新建和改造的页面/组件/Hook/helper遵守 `docs/modern-cinema-upgrade-plan.md` 第14节：业务规则进纯模型/core或服务，禁止Node/process/Buffer/Electron直接依赖，只消费统一服务/模型/Design Token/错误信封 `{ok:false,error:{code,message,retryable}}`。仅 `src/platform/electron/` 可调用桥；`src/main.jsx` 仅composition导入具体适配器并注入，`App.jsx` 无特权。`src/core`、`src/services`、`src/platform/{contracts,electron}` 已于 6.56 创建并有单测，但**尚未接入** `src/main.jsx`/`App.jsx`/既有页面；S3 页面迁移时逐步注入，不假称业务已服务化。
- Wave 1 代码位置：共享核心/参考实现 `src/core/**`（含 `sync/`）；服务契约 `src/platform/contracts/**`、Electron 适配 `src/platform/electron/**`、`src/services/**`；无头服务端/容器 `server/**`、`Dockerfile`、`docker-compose.yml`；Web/PWA `web/**`（`npm run build:web` → `dist-web`）与 `scripts/check-web-acceptance.mjs`；原生工程 `clients/{android,apple,harmony}/**`（Android 已编译 debug APK 但未真机；Apple/Harmony 未编译）；同步一致性夹具 `conformance/sync/**`（仅 JS 参考实现消费）；检查脚本 `scripts/check-platform-*.cjs`、`scripts/check-native-*.cjs`、`scripts/check-android-build.cjs`（除后者外由 `scripts/test.cjs` 自动纳入，2026-12-29 共 138 项平台检查）。
- 边界门禁 `scripts/check-platform-boundaries.cjs` 与 `scripts/platform-boundary-baseline.json` 冻结既有违规文件SHA-256与违规列表；只允许字节未改旧文件保留，任何新建/改造/改名文件必须零违规，不能用全仓净减少抵消。扫描含 `src/ui/pages/helpers/core/services`、未挂载页和间接本地依赖，core/services禁导具体平台/重导出；纯契约目录仍禁Node/桥。不得自动更新baseline掩盖新增违规。静态门禁不替代业务归属、Token/a11y、真实窗口与专项测试，不破坏Windows数据/更新/安全。
- HongGuo Sync 已有 **JS 参考实现与单测**（`src/core/sync/{protocol,conflict,client-engine}.mjs`、`server/sync/index.mjs`、`server/sync/__tests__`、`conformance/sync/*.json`），但未接入任何客户端界面；服务端是单命名空间单用户原型，无 TLS/限流/多用户隔离，原生端尚未消费完整冲突夹具——**不等同已上线或正式支持**；官方账号进度不计Sync；规范只看架构第4节。墓碑至少180天**且**所有未撤销活跃设备确认越过才回收（不按最后在线时间静默移除；`activeWindowMs` 仅保留配置），过期游标先快照重基再推（快照中缺失且 baseVersion>0 的待推操作按墓碑丢弃）；显式reset新代际优先旧completed/sample。N/N-1明确当前与上一主版本，次版本只兼容加法。P3–P9先本地业务/Sync契约预留，P10后逐端启用，不循环依赖。媒体文件/本地路径/签名地址/官方Cookie不上传；令牌/设备身份安全存储失败时停Sync注册上传、提示会话降级，拒绝明文回退；令牌只存哈希、仅注册返回一次，`HONGGUO_SETUP_KEY` 配置后注册/撤销需恒定时间校验。
- 平台选型先原型再定案：iOS不能复用Node/任意子进程，但可另评估FFmpeg库及许可/审核；TV首选候选Compose for TV而非新Leanback；AAOS按驻车视频类别/OEM/审核与UX限制，不笼统禁止或允许；HarmonyOS按系统版本比较ArkTS与RN/Flutter适配备选。
- 维护要求：平台状态、能力、优先级或契约变化时，同提交更新8份相关平台/产品/状态文档中的受影响内容；Modern Cinema第12/13节S2.1/S2.2历史验收必须保留，第14节是现行S3规范；实际候选与发行结果另记，不冒充已发布。

## 6.58 发行

- 6.58（内部 `6.58.0`）已于 2026-12-31 正式发布，标签 `v6.58`，冻结源码 `548cb107e924ccc902f976d2d0297abcfda8078a`；安装器 `hongguo-downloader-6.58-win-x64-setup.exe` 157,219,262 字节，SHA-256 `154b80e23907e8a1e62ba87f3e6d3e8997749072cfc42bf3a4e952b928b7cd1d`；`latest.yml` 455 字节，SHA-256 `74b6e490f1e02015930668a7241ea719ffb4e226f125314c530eb0696a1aa0c1`，`version: 6.58.0`。回执见 `docs/release-6.58.md`。
- 内容：修复应用内更新安装时“无法关闭应用，请手动关闭后重试”导致更新卡住的问题。`src/native/app-update-installer.js` 新增 `prepareForInstall` 钩子并把 `finishInstall` 异步化、安装前先准备退出；`main.js` 新增可中断前置检查与原生 `before-quit-for-update` 处理，进入更新退出后释放托盘关闭拦截与普通退出清理阻塞；`build/account-uninstall.nsh` 新增 `customCheckAppRunning`，仅在 `${isUpdated}` 分支对确切旧可执行文件强制关闭并重试（手动安装/卸载保留原生提示）。打包期修复自定义宏两处编译问题：去掉重复 `Var` 声明、在自定义 include 内无条件引入 `getProcessInfo` 并声明 `Var pid`（共享 header 先于 allowOnlyOne 执行导致其守卫跳过）。Windows 桌面运行逻辑、数据格式与更新链路与 6.57 相同。
- 同提交 CI：main Test `52957811318`、Platform artifacts `52957811331`、CodeQL `52956865331`、标签 Test `52960353626`、Windows 候选 `52960353630`（含 6.57.0→6.58.0 安装器升级）、受控发布 `52961391193`、6.57→6.58 在线更新 `52961588765`（旧版提示、下载校验、安装时旧进程退出、重启 6.58.0.0、资料保留）全部成功。
- 门禁与后续：`previousRelease` 现为 6.57.0 与 SHA-256 `17366fa7e662744abf5d073ded5d6d637929f64470953fc1e9ca7638b30b8cd1`；下一轮 bump 到 `6.59.0` 时必须改为 6.58.0 及上述 SHA-256。本机完整 `npm test` 仍受 safe-delete 策略影响存在环境性失败，以 CI 为准；Windows 10 独立实机、安装版逐集实播与声音输出、Android 真机等既有验收缺口未变化，仅 ByteVC2 分集仍不支持。

## 6.57 发行

- 6.57（内部 `6.57.0`）已于 2026-12-30 正式发布，标签 `v6.57`，冻结源码 `79bd329e5587616f3812fb6fec45c586d5dec6fd`；安装器 `hongguo-downloader-6.57-win-x64-setup.exe`，157,221,388 字节，SHA-256 `17366fa7e662744abf5d073ded5d6d637929f64470953fc1e9ca7638b30b8cd1`；`latest.yml` 455 字节，`version: 6.57.0`。发行回执见 `docs/release-6.57.md`。
- 内容：合并 `package.json` 重复的 `overrides` 键，恢复被静默丢弃的 `@electron/asar` 4.3.4、`cross-spawn` 8.0.0 与嵌套 minimatch 3.1.5 / 5.1.9 锁定，`minimatch` 11.0.25 限定作用域以保持 `npm sbom` 通过；重新生成锁文件（`npm audit` 全树 0 漏洞）；版本检查脚本新增 JSON 重复键检测与 `package.json`/`src/core/version.mjs`/Android `Models.kt` 版本一致性断言，移除服务端测试硬编码 `6.56.0`；Android 播放页等待分集详情就绪后再准备 MediaItem（修复 `vidIndex=0` 后台进度竞态，`:app` 6→7 项 JVM 测试）；纳入 6.56 之后的 Android 后台播放/续播源码。Windows 桌面端运行逻辑、数据格式与更新链路与 6.56 相同。
- 同提交 CI：main Test `52755738873`、Platform artifacts `52755738718`、CodeQL `52755738732`、标签 Test `52756603070`、Windows 候选 `52756603196`、发布 `52758492645`、README 同步 `52758618078`（提交 `839f5c4`）、6.56→6.57 在线更新 `52758958497` 全部成功。
- 门禁与后续：`previousRelease` 现为 6.56.0 与 SHA-256 `e0fd9119b1b3f23cc70696a40c93b96c42c3d1aa830f204d18f65095c753e1c6`；下一轮 bump 到 `6.58.0` 时必须改为 6.57.0 及上述 SHA-256。本机完整 `npm test` 仍受 safe-delete 策略影响 5 项环境性失败，以 CI 为准；Windows 10 独立实机、安装版逐集实播与声音输出、Android 真机等既有验收缺口未变化，仅 ByteVC2 分集仍不支持。

## 6.56 实施（Wave 1）

- 2026-12-28 按用户要求并行实施全部平台工作流：共享核心（`src/core/**`，84 项单测）、同步核心/客户端/服务端（`src/core/sync/**`、`server/sync/**`，60 项含 e2e）、服务契约与 Electron 适配（31 个服务方法、27 个映射真实 `electronAPI`，40 项）、无头服务端 + Docker/NAS 文件（28 项）、Web/PWA（70 项单测 + 构建/PWA/静态 49 项检查）、原生源码与构建配置（`clients/{android,apple,harmony}`）、Linux/macOS 构建配置与 `platform-artifacts` CI 工作流。
- 2026-12-29 补齐真实构建与自动化验收：main Test `52544423984`（单元 + 138 平台检查）、Platform artifacts `52544424020` 全绿——Web 以 ffmpeg 真实 MP4 在无头 Chromium 解码播放并落盘进度；Docker 镜像构建且容器 `/api/health` 通过；Linux 产出 AppImage/deb 且 deb 安装后主窗口可见；macOS 静态配置 13/13。本机装 Gradle 8.9 + Android SDK 35 后 `:core:test` 21/21，`:app`/`:tv`/`:automotive` 产出 3 个 debug APK 并经 aapt2 校验（`scripts/check-android-build.cjs`）；Apple/Harmony 静态契约门禁 12→22 项、XCTest 34 用例。
- 平台检查由 129 增至 138；边界守卫 `97 files scanned, 38 frozen legacy, 0 new/modified violations, 26 rule tests`（baseline 未改）；`npm run build:web` 生成 `dist-web`；`server/app.mjs` 冒烟验证静态托管/安全头、健康检查与同步 `/api/sync/*` 注册、setupKey 校验、推送、拉取、401 路径。
- 未接入 `main.jsx`/`App.jsx`/既有页面；Windows 运行时逻辑与 6.55 相同。`previousRelease` 已改为 6.55.0 及 SHA-256 `a59221d77c6bade6fa949db7b30ef3b1b1e31a3e7d9ca10051988808d4d8fb44`；`PRODUCT_VERSION` 与 package 同步为 `6.56.0`；Linux artifactName 同步 6.56（`build:linux` 需 `-c.extraMetadata.homepage` 供 deb/fpm）。
- 如实限制与发布状态：**v6.56 Windows x64 已正式发布**（冻结 `a37c518`，安装器 SHA-256 `e0fd9119…e1c6`），6.55→6.56 应用内更新 `52646741512` 通过、旧版用户能收到更新提示；Linux AppImage/deb、Web/PWA、Docker 镜像与 Android debug APK 以预发布 `v6.56-beta.2` 提供，**均不构成正式支持**。Android APK 仅 debug 签名、未 adb 安装/真机运行；Linux 仅 Ubuntu CI 安装启动、未播放/下载/迁移；Web 未多浏览器矩阵/真实上游内容；macOS/iOS/tvOS/HarmonyOS 未编译未签名；Sync 单用户单命名空间原型未接入客户端；上游搜索在本机返回 HTTP 444。详见 `docs/release-6.56.md`。

## 6.55 发行

- 6.55（内部 `6.55.0`）已于 2026-12-28 正式发布，标签 `v6.55`，冻结源码 `c9872b04b26efd6118d4f3414d54a3a2459f287b`；安装器 `hongguo-downloader-6.55-win-x64-setup.exe`，157,217,080 字节，SHA-256 `a59221d77c6bade6fa949db7b30ef3b1b1e31a3e7d9ca10051988808d4d8fb44`。发行回执见 `docs/release-6.55.md`。
- 内容：承接 S2.2 首页/发现组件化与独立详情、`a865fd8` 海报地址安全校验；新增平台路线图/支持矩阵/跨平台架构/HongGuo Sync v0 设计与 S3 静态边界守卫；修复 `check-routes.cjs` 仅接受 LF 导致 6.54 Windows 候选失败的 CRLF 问题（不改应用路由）。
- 同提交 CI：标签 Test `52298406495` 与 Windows 候选 `52298406462` 成功（840 单元测试、129 项平台检查、安装载荷 4 文件逐字节、首启浅色、隔离安装、同版本重装、6.53.0→6.55.0 真实安装器升级）；发布 `52300241990`、README 同步 `52300373934`（提交 `9020c8e`）成功；6.53→6.55 真实应用内更新 `52300421252` 成功（旧版显示更新提示、下载校验、安装重启、隔离资料保留且版本为 6.55.0.0）。
- 门禁与边界：`previousRelease` 在 6.55 周期保持真实上一正式版 6.53.0；下一轮 bump 到 `6.56.0` 时必须把 `previousRelease` 改为 6.55.0 及上述 SHA-256。本机整测主单元 840/840 通过，但后续平台检查有 5 项触发 safe-delete 批量清理拦截，整轮以 CI 为准；本轮未新做整集播完、自动连播、声音输出、安装版逐集实播或 Windows 10 独立实机验收；仅 ByteVC2 分集仍不支持。其他平台仍未开始，HongGuo Sync 仍未实现。

## 6.53 发行

- 6.53（内部 `6.53.0`）已于 2026-12-26 正式发布，标签 `v6.53`，冻结源码 `ca3ce26a815f2c8cad8cdd6bb1140b8a84c6b11a`；安装器 SHA-256 `f42d342467d4b92422dfc7b434565ddf4cc5629152dadfa03aef8589f00f7bdd`（157,210,505 字节）。发行回执见 `docs/release-6.53.md`。main 上 `package.json` 保持 `6.53.0`、`previousRelease` 保持 6.52.0（否则 `--config` 的版本递增断言会失败）；下一轮 bump 到 `6.54.0` 时必须同步把 `previousRelease` 改为 6.53.0（SHA-256 `f42d342467d4b92422dfc7b434565ddf4cc5629152dadfa03aef8589f00f7bdd`）。
- 同提交 CI：标签 Test `51956400422` 与 Windows 候选 `51956400462` 成功（807/807 单元测试、124 项平台检查、安装载荷逐字节核对、首启浅色、隔离安装、同版本重装、6.52.0→6.53.0 真实安装器升级）；发布 `51957902059`、README 同步 `51957987960`（提交 `d09be56`）成功。正式资产严格为 6.53 安装 EXE 与 `latest.yml`。
- 本机验收边界：未在显卡冻结实机复测、未做真机人工拖动与安装版逐集实播；仅 ByteVC2 分集仍不支持。PR #64（axios 1.22.0）已被 1.23.0 取代并关闭。`check-windows-installer.cjs` 末尾曾硬编码打印 `real 1.80`（实际 `previousRelease` 与 `installer-result.json` 均为真实版本），已在 main 改为插值真实版本。
- 历史背景：2026-12-21 源码版本升至 `6.53.0` 时 `previousRelease` 为 6.52.0（SHA-256 `a1207ddff745b4c2058965a982db811eca414b42c7d0ebf604a50c77452a8088`）。
- 代理规则：自定义代理仅允许 HTTP/HTTPS（含 Clash 混合端口），`validateProxyDraft` 与 `test-proxy` 拒绝 SOCKS4/SOCKS5/FTP；旧 SOCKS 配置启动时经 `applyProxyForStartup` 临时直连且不改写落盘设置。设置页预设为 7890/7897/10809/8080。
- 凭据规则：axios 环境代理分支不会 decode URL 中的 `username/password`，含特殊字符或中文的密码经环境变量会变成编码串导致 407。`main.js` 的 `axiosProxyOptionFromUrl` 生成带原始 `auth` 的显式 proxy，自定义模式下由 axios 请求拦截器接管未显式指定 `config.proxy` 的 http(s) 请求（尊重 `proxy: false` 与非 http 目标），`test-proxy` 复用同一构造函数，保证测试与业务线上凭据一致。
- axios 已升至 `1.23.0`（修复 GHSA-26pv-57r2-4g6r），不再依赖外部 `proxy-from-env`；`check-proxy-routing.cjs` 与 `check-download-safety.cjs` 改为 VM 加载 `axios/unsafe/helpers/proxyFromEnv.js`（去掉 `export ` 后导出 `getProxyForUrl`）。`builder-util-runtime@9.7.0` 已显式列入 `dependencies`。
- 分隔条兜底：`Player.jsx` 的 `endEpisodeResize` 先清 `episodeResizeDragRef.current` 再 `releasePointerCapture`（防重入），手柄监听 `onLostPointerCapture`，拖动中监听窗口 `blur` 结束拖动并保存宽度。
- `gpu-safety.js` 的 `parseEventXml` 兼容单/双引号属性（同一属性引号须配对）；本机 `wevtutil` 实际输出为单引号，原“单引号导致检测失效”猜测已排除。
- Issue #62 为 #61 同根因的再次自动上报（6.49.0，2026-12-21 19:26，早于 6.52 发布），6.52 启动时的 7 天窗口检测可命中其日志中的 `nvlddmkm` Event 14；已回复并关闭 #61/#62，若 6.52+ 仍复现需重新打开。Issue #63 为 12-24 播放健康探针短暂失败自动上报，探针恢复后已自动关闭。
- 本机测试注意：WorkBuddy 环境默认开启 `CODEBUDDY_SAFE_DELETE_*` 批量删除阈值 50 拦截，会拦截 HLS/合并等测试脚本对 `.local/analysis` 下临时分段的清理并造成硬链接/403 断言级联假失败；本地全量测试需在非沙箱且调高阈值后运行，正式发布门禁以 GitHub CI 候选为准。

## 6.52 发行

- 6.52（内部 `6.52.0`）已于 2026-12-21 正式发布，标签 `v6.52`，冻结源码 `919ae6dcec92d653220007420b801eada1b3d8f3`；承接 `v6.51` 的 Issue #61 GPU 安全模式修复，并新增播放页视频区与选集栏之间的可拖动分隔条。发行回执见 `docs/release-6.52.md`。
- 分隔条：`Player.jsx`/`Player.css` 在 `.player-viewing-layout` 中增加 `role="separator"` 手柄，选集栏宽度 240–560px、视频区至少 320px，双击或 `Home`/`Enter` 恢复 320px，方向键步进 16px，宽度持久化到 `localStorage` 的 `hongguo:player-episode-width`；竖屏、窄屏单列与小窗模式隐藏。`scripts/check-window-layout.cjs` 已加对应断言。
- 未发布标签：`v6.50` 因 `check-gpu-safety.cjs` 依赖主机平台导致 Test 失败（见 `docs/release-6.50.md`）；`v6.51` 的 Test 与 Windows 候选已通过，但分隔条在标签后提交，为不移动标签而合并为 `6.52`（见 `docs/release-6.51.md`）。
- 2026-12-20 修复 Issue #61 播放中画面冻结（声音继续、鼠标可动）：用户日志显示冻结瞬间 `nvlddmkm` Event 14，属显卡驱动重置，应用内无法解冻；应用侧改为避免继续驱动异常显卡。记录见 `docs/issue-61-gpu-freeze.md`。
- `src/native/gpu-safety.js` 为唯一启动策略：安全模式调用 `app.disableHardwareAcceleration()` 并移除三个 GPU 强制开关；正常模式保持原开关。打包 Windows 且已有 `data.json`、用户未选择过 `gpu_safe_mode` 时，启动早期同步查询最近 7 天的 `nvlddmkm` Event 14 / `Display` Event 4101（`wevtutil` 限时 1.5 秒，失败按无事件），命中则自动启用并保存 `gpu_safe_mode: true` / `gpu_safe_mode_auto: true`；用户明确关闭后不再自动开启。
- 安全模式下兼容转码只允许 `libx264`；设置页新增「GPU 安全模式」开关，播放器强制开启兼容模式并锁定按钮。设置保存关闭时清除 `gpu_safe_mode_auto`，保存其他字段时保留。
- 验证：新增 9 项单元测试与 `scripts/check-gpu-safety.cjs` 7 项；全量单元 803/803 通过；平台检查 123/124 通过（唯一失败为既有本机 `check-installer-payload.cjs` 截断产物问题）；CI 标签 Test `50806557984` 与 Windows 候选 `50806557978` 成功（124 项平台检查、隔离安装、同版本重装、6.49.0→6.52.0 升级）；发布 `50808859958`、README 同步 `50808961082` 成功；未在实机复测冻结、未做真实鼠标拖动验收；下一轮 `previousRelease` 基线更新为 6.52.0 已完成。

## 6.48 发行

- 6.48（内部 `6.48.0`）已于 2026-12-17 正式发布，标签 `v6.48`，冻结源码 `4471b76e2fb39c1f52d73a94fec17bcd833c15ee`；默认 App 线路只返回低清（如 720P）时自动补找同集更高清片源（最高 1080P）。发行回执见 `docs/release-6.48.md`。
- 画质升档：`app-source.js` 的 `fetchAppPlayUrlFresh` 在主模型低于目标画质（自动为 1080，手动按档位）时，按 `selectedIndex` 之后顺序尝试剩余 App 线路（`preload-alternate` → `video_tab` GET → 单集 `video_model`），单请求 ≤1.5s、受 `overallDeadline`/取消约束；`player`/`model` 线路不参与，`source-only` 上游与受保护模型保持原样。升级失败/无更高清必须保留原可播结果；严格 1080P 仅在所有 App 线路都无 1080P 时才抛 `QUALITY_UNAVAILABLE`；手动固定低档位不升档。
- 夹具注意：`scripts/check-app-source-v5.cjs` 合成片源须为 1080P（含 `vwidth`/`vheight`），写成 720P 会触发升档并改变预期结果。
- 验证：本机单元 794/794 通过（新增 `app-source-quality-upgrade.test.cjs` 7 项）；CI 标签 Test `50063695467` 与 Windows 候选 `50063695530` 均输出「unit tests and 123 platform checks passed」，候选含隔离安装、同版本重装与 6.47.0→6.48.0 真实安装器升级；发布 `50066231557`、README 同步 `50066372970` 成功；真实取源抽查 36 个分集均为 App 1080P。
- 仅 Windows x64；本轮未做本地安装版逐集实播与用户实机确认；播放能力仍按线路与分集逐集判断；仅 ByteVC2 分集不支持；下一轮 `previousRelease` 基线更新为 6.47.0 已完成。

## 6.47 发行

- 6.47（内部 `6.47.0`）已于 2026-12-16 正式发布，标签 `v6.47`，冻结源码 `5db8dbc58844f3b6a3676a5cb5b7d98cb7f3cf35`；修复官网加固后分集/取源失败导致的无法播放，并新增登录红果账号后的播放进度同步。发行回执见 `docs/release-6.47.md`。
- 取源回落：`fetchEpisodeListFresh` 在官网与旧 preload 接口（HTTP 200 空正文）都失败后，回落到 App 签名完整目录接口 `bookapi/directory/all_items/v/`（`signedDirectoryRequest`，V5 签名，`need_version=true`，a/b 双主机）；运输层取消/超时错误必须转为中文「加载超时或连接中断」。
- 进度同步：POST `/reading/bookapi/read_progress/upload/v1/`，同集 30 秒节流、`ended/force` 绕过；`refreshHistory` 优先读 `read_progress/list/v1/` 并以 `multi-detail/v1/` 补全标题封面，回退 `read_history/list/v1/`。`refreshHistory` 的 catch 中必须重新抛出 `ERR_CANCELED`，否则退出/切换账号会触发回退请求并导致单元测试挂起。未登录不得发送账号请求。
- 打包注意：本地仓库不含 `build/ffmpeg` 二进制（被忽略），需从遗留安装目录补齐并核对哈希；`scripts/check-windows-installer.cjs` 的 `previousRelease` 已更新为 6.46.0。
- 验证：`npm test` 单元与 123 项平台检查通过；CI 候选 `49826962128` 含隔离安装、同版本重装与 6.46.0→6.47.0 升级；本地安装版覆盖安装后重启实测目录、观看记录与播放通过；用户确认视频可播。
- 仅 Windows x64；播放能力仍按线路与分集逐集判断；仅 ByteVC2 分集不支持。

## 6.46 发行

- 6.46（内部 `6.46.0`）已于 2026-12-05 正式发布，标签 `v6.46`，冻结源码 `1657c3d521fc0252bce5997f2813c883cb11309f`；下载管理页改为「剧 → 集数分段 → 分集」三级折叠，分集行只保留剧名与集数，合并剧名下拉不再在聚焦时全量扫盘。发行回执见 `docs/release-6.46.md`。
- 视图规则：一级按 `series_id` 聚合剧卡片，超过 100 集按任务顺序切成「第 001 – 100 集」等分段，三级是分集行；未筛选且（多剧超过 40 项或单剧超过 300 集）时自动分组，筛选固定回落平铺分页。默认只展开有进行中、等待重试或失败任务的剧，「展开全部」必须同时展开二级分段。
- 自动展开的 effect 不得无条件 `setState`：进度事件每 200ms 合批，无实际新增却写入会破坏「进度事件只产生一次任务更新」的既有断言。手动展开/收起的剧记入 `groupsTouchedRef`，后续自动展开不得把它们重新拉开。
- 标题规则：列表显示由 `hongguoInfo.series_title` 与 `vid_index` 生成「第 057 集 《剧名》」，`ep_title` 只进悬停提示与搜索。新任务入队标题不再拼接剧情文字，但 `hongguoInfo.ep_title` 必须保留；**不要为旧任务改写 `title` 做迁移**，渲染层已统一显示。
- 合并下拉：不得在 `onFocus` 触发 `getSeriesList({ downloadedOnly: true })`；全量扫盘只允许发生在进入页面与显式「扫描下载目录」，其余靠下载完成、删除事件更新。选项按最近下载排序并标注已下载集数。
- 验证：本机 978 项单元测试全过；123 项平台检查中 118 项整轮通过，5 项受本机沙箱单次批量删除上限影响、单独重跑通过；下载管理检查 22 项通过。CI 候选输出「unit tests and 123 platform checks passed」，NSIS 隔离安装、同版本重装与 6.45.0→6.46.0 真实安装器升级通过。
- 仅 Windows x64；未在隔离安装版内逐集实播。分组视图「展开全部」会把上千集一次性渲染，低配机器可能短暂停顿，属已知性能边界。

## 6.45 发行

- 6.45（内部 `6.45.0`）已于 2026-12-04 正式发布，标签 `v6.45`，冻结源码 `c9f68ab88e5620a1509db2b226deb61d7f13fea5`；只修下拉框聚焦态的箭头铺满整格与红色双层描边，发行回执见 `docs/release-6.45.md`。
- 根因一：`.input-field:focus` 使用带 `var()` 的 `background` 简写，计算期展开时把未写出的 `background-repeat`/`position`/`size` 重置为初始值，按钮图仍在，于是 12px 箭头变成平铺。**`.input-field` 相关规则只能写 `background-color`。**
- 根因二：全局 `input/select:focus-visible` 的 3px 实心 outline 与 `.input-field:focus` 的 3px 光晕叠加成两层。现由 `.input-field:focus-visible { outline: none }` 收敛为一层边框加光晕；其他自带聚焦轮廓的控件不受影响。
- 守卫：`scripts/check-window-layout.cjs` 断言任何命中 `.input-field` 的规则都不得出现 `background` 简写，且 `.input-field:focus-visible` 必须声明 `outline: none`；用 6.44 的 CSS 反向验证会失败。
- 验证：本机 `npm test` 978 项单元测试通过；CI 候选输出「unit tests and 123 platform checks passed」；Electron 45.5.0 窗口内浅/深两套聚焦计算样式均为 `no-repeat` / `calc(100% - 10px) 50%` / `12px 12px`、`outline` 为 `none`；NSIS 隔离安装、同版本重装与 6.43.0→6.45.0 升级通过。
- 遗留：本轮候选的上一正式版基线仍是 6.43.0，发行后已把 `scripts/check-windows-installer.cjs` 改为 6.44.0；未在隔离安装版内逐集实播（本版未改播放链路）；Release 正文的升级基线表述已按实际修正，资产与标签未改动。

## 6.44 发行

- 6.44（内部 `6.44.0`）已于 2026-12-04 正式发布，标签 `v6.44`，冻结源码 `9df44fa407bd553d3e2e41ff354ede096e65dd0a`；重做玻璃质感与启动主题一致性，修复下载临时文件清理误判失败与分集列表重试不响应取消，并为加密分集加入 contentKey 解密兜底。发行回执见 `docs/release-6.44.md`。
- 玻璃质感的真实根因是构建，不是 CSS 覆盖：Vite 8 默认浏览器目标让 lightningcss 把标准 `backdrop-filter` 整条删除、只留 `-webkit-` 前缀，而 Electron 45 的 Chromium 已不再把该前缀当别名，导致发行版 51 处玻璃声明全部失效。修复为 `build.cssTarget: 'chrome130'`，且玻璃声明必须写字面量——含 `var()` 的值仍会被降级成前缀。**修改 `vite.config.js` 的 CSS 目标前先用真实窗口读 `getComputedStyle().backdropFilter` 复核。**
- 启动画面改为跟随主题；`initializeFallbackTheme` 必须复用 `theme.js` 的 `applyStoredTheme()`，不得用「保存值是否为 dark」的二值判断（会把「跟随系统 + 系统深色」判成浅色）。
- 解密兜底：`cencCompatibility()` 是 JS 链的唯一准入断言（cenc 方案、显式 senc、8 字节 IV、无 subsample、32 位 stco、senc 长度吻合）；断言不通过必须交回内置 FFmpeg，绝不静默尝试。`decryptContentKeyWithFallback()` 先 FFmpeg，兜底失败要保留原始错误并附 `fallbackReason`。
- 验证：`npm test` 978 项单元与 123 项平台检查通过；真实 Electron 窗口浅/深双主题玻璃 `blur` 生效、全新 profile 首启为浅色；真实加密分集两条解密路径逐帧一致。CI 候选完成隔离安装、同版本重装与 6.43.0→6.44.0 安装器升级。
- 仅 Windows x64；正式资产为安装 EXE 与匹配 `latest.yml`。仅提供 ByteVC2 的分集继续提示不支持；其他剧集、分集与线路仍需逐集判断。
- 遗留：本轮未在隔离安装版内逐集实播，界面与解密验收来自源码级真实窗口与真实分集；不得把 CI 安装通过写成实播通过。

## 6.43 发行

- 6.43（内部 `6.43.0`）已于 2026-12-04 正式发布，标签 `v6.43`，冻结源码 `a297912dbe85879cf996864b63255bc11aaaef06`；修复两处用户可见故障：个别分集提示「视频解密失败」实际是只提供 ByteVC2 编码、内置 FFmpeg 无法解码；下载页封面破图实际是详情接口返回 HEIC。发行回执见 `docs/release-6.43.md`。
- ByteVC2 处理：`parseAppPlayModel` 不再把 `bytevc2` 当可播候选，仅 ByteVC2 时抛 `BYTEVC2_UNSUPPORTED`；`fetchAppPlayUrlFresh` 对 preload 主路由做一次兼容重问，只把 `biz_param.device_level` 换成 4（`COMPAT_MODEL_DEVICE_LEVEL`），路由、签名、请求体形状与画像常量不变，失败即保留明确提示并停止自动重试与画质降级。单变量证据见 `docs/playback-bytevc2-2026-12-04.md`。
- 封面处理：`src/native/cover-url.js` 的 `compatibleCoverUrl()` 是唯一出口规则；白名单 HEIC 改写为 `p3-novel.byteimg.com{对象路径}~tplv-shrink:640:0.image`，其余 HEIC 返回空串走占位；搜索、目录、详情、下载库回填与剧库读入（原地归一化，不改引用语义）统一调用。证据见 `docs/cover-heic-2026-12-04.md`。
- 验证：`npm test` 785 项单元与 122 项平台检查通过；用户剧集第 1、2、3、21、57、250 集整集静音解码通过；详情封面实测 200 / `image/jpeg`；候选升级基线已改为 6.42.0 安装器。
- 仅 Windows x64；正式资产为安装 EXE 与匹配 `latest.yml`。只见 ByteVC2 且无 HEVC 档位的分集继续提示不支持；其他剧集、分集与线路仍需逐集判断。

## 6.42 发行

- 6.42（内部 `6.42.0`）已正式发布，标签 `v6.42`，冻结源码 `16772b3ca01b9bdbd7c0b274441af5e9564e395d`；修复 2026-12-03 App 播放签名改版：画像 `74732` / `7.4.7.32`、Medusa 字段 21=`369`、设备信封补齐至字段 38，单集 `video_model` 改为扁平 gzip 请求体。单变量证据与限制见 `docs/playback-source-2026-12-03.md`，发行回执见 `docs/release-6.42.md`。
- 验证：`npm test` 778 项单元与 122 项平台检查通过；用户报告剧集 250 集连续且 5/5 采样取源、媒体检查通过；随机 3 部剧 15 个采样三层通过；随机第 21/61/65 集与用户第 57 集整集静音解码通过；隔离安装的 6.42.0 第 1/57/200/220/250 集实播通过；候选包含 6.41.0→6.42.0 真实安装器升级。
- 仅 Windows x64；正式资产为安装 EXE 与匹配 `latest.yml`，旧客户端清单保留。仅提供 ByteVC2 的分集继续提示不支持；其他剧集、分集与线路仍需逐集判断，不得把本轮结果推广为全平台可播。
- 依赖与安全：vite `8.4.0`、js-yaml `5.5.0`、actions/cache `6.1.0`、actions/download-artifact `8.0.2`；`tar` `8.1.0`、`cross-spawn` `8.0.0` 通过 overrides 固定到修复版本，`npm audit` 为 0。`@xmldom/xmldom` 保持 `0.8.15`：`0.9.12` 会破坏 NAS NFO 身份回读，且当前没有对应安全告警。

## 6.40 发行

- 6.40（内部 `6.40.0`）已正式发布，标签 `v6.40`，功能与 6.38 相同，取代已撤回的 6.39；范围与回执见 `docs/release-6.40.md`。
- **6.39 从未提供可用安装包**：首发包把主程序截断为 103,537,547 字节写入，安装后无法启动；发行已删除。修复版无法沿用版本号——仓库启用发行不可变，GitHub 永久保留已发布标签名，`v6.39` 无法再创建，因此修复版为 6.40。记录见 `docs/release-6.39.md`。
- **打包与发布门禁**：先把 `dist/win-unpacked` 暂存到非云同步目录并逐文件校验，再用 `electron-builder --prepackaged` 从副本打包；发布前必须跑 `node scripts/check-installer-payload.cjs`（逐字节核对安装出的主程序、`app.asar`、ffmpeg、ffprobe），并用安装出的程序完成逐集播放实测。
- 本项目是 GPL-3.0 派生作品（上游 `327044572/hongguo-downloader`、`zhenyong97/hongguo-downloader`、`jackotom/hongguo-drama` 与 `src/native/licenses/LICENSE.drpys.txt` 均为 GPL-3.0），**不得改动 `LICENSE`、`package.json` 的 license 字段或 README 徽章为闭源许可**，也不得只闭源单个模块。
- 源码继续公开在仓库；"源码不进仓库、只随 Release 附源码归档"的临时做法已作废。v6.38/v6.39 的播放取源修复已在公开 `main` 上。

## 6.38 发行

- 6.38（内部 `6.38.0`）已正式发布，标签 `v6.38`，正式资产为 Windows x64 安装 EXE 与一一对应的 `latest.yml`；范围、验收与限制见 `docs/release-6.38.md`。
- 后续集播放已在本次修复：打包程序逐集实测《嫌疑人的秘密2藏金生死线》第 6、22、34、68、88 集通过，第 22 集真实播完后自动切到第 23 集；`npm test` 主单元 778 项与平台检查 119 项全部通过。
- 2026-11-26 曾按要求短时改为"源码不进公开仓库"，该做法与 GPL-3.0 派生关系冲突，当日晚已恢复常规开源；6.38/6.39 的播放取源修复现已在公开 `main` 上（单集 `video_model` 路由与网页优先顺序）。本地分支 `private/6.38-core` 与 `backups/` 备份继续保留，作为历史对照。
- 仍需补做的门禁：本机安装、重装、卸载清理、旧版应用内更新与声音输出验收；未执行的部分不得在任何文档或发布说明中写成通过。
- 其他剧集与其他分集仍按线路逐集判断，不得用本次 5 集结果推广为整部剧或全平台可播。

- 2026-12-28现状补注：旧 `private/6.38-core` 分支先完整打包为 `backups/private-6.38-core-20261228.bundle` 并通过verify后已移除，当前本地/远端仅main；这是当前整理结果，不改写当时分支/备份继续保留的历史记录。

## 6.37 发行

- 6.37（内部 `6.37.0`）基于 6.35 主线修复独立搜索、详情、媒体流生命周期及下载错误脱敏；完整审计与验收见 `docs/independent-client-audit-2026-11-25.md`、`docs/release-6.37.md`。
- 后续集必须单独验收，不能用第 1、2 集通过代表整部剧。官网跳回首集须拒绝错播，公开窗口不可写死；官网不提供本集不能推定账号、付费或 DRM，也不能阻断仍合法可用的独立 App 提供方。
- 官网公开完整分集、实际画面、重启独立运行、安装和旧版更新分别验收；App 空响应仍未恢复，不得将公开线路通过扩展为受限内容或 DRM 授权通过。
- 原工作区未提交更新稿已保存备份和 stash；其他工作树保留。正式资产仅安装 EXE 与匹配 `latest.yml`，旧客户端更新清单不得删除。
- 6.37 已于 2026-11-25 21:34:47（北京时间）正式发布，标签 `v6.37`，冻结源码 `79ebd3bc8484b093cbfcb2d8b729f5fdc1b8a21c`。同一冻结提交的标签 Test、Windows 候选及实际安装/重装/1.80 升级通过；发布后，在 README 同步后的 main 上执行 v6.35 → v6.37 实际应用内更新通过。后续集 6、34、68 的播放仍未通过。正式 CI 安装包摘要与本地播放包分别记录，不混用。

## 6.35 发行

- 6.35（内部 `6.35.0`）已正式发布，标签 `v6.35`，冻结源码 `1db87d8925f261ba3643b6f6f94f34af569e0f0a`；Windows ASAR 路径检查、实际安装、重装、账号保留、卸载清理、真实 1.80 升级与 v6.33 应用内更新均通过，范围见 `docs/release-6.35.md`。
- 正式资产仅 Windows x64 安装 EXE 与匹配的 `latest.yml`；旧客户端更新所需清单必须保留。v6.34 因候选验收失败未发布，冻结标签不移动。
- App HTTP 200 空响应仍未恢复；6.34 真实媒体与账号回执不得改写成 6.35 新执行的整集验收。

## 6.34 发行目标

- 6.34（内部 `6.34.0`）整合账号会话管理、统一播放调度、版本化请求配置、故障分类、有界恢复与脱敏播放诊断；实现与验收边界见 `docs/playback-stability.md`。
- 网页账号 Cookie 是否被 App 播放接口接受必须以配对实测为准。App HTTP 200 空响应仍未恢复；官网线路只处理平台明确允许公开访问且完整时长校验通过的分集，不把预览或取得地址当成整集播放成功。
- 最终全量测试、冻结源码 Windows x64 候选、Electron 实际播放与旧客户端更新验收须完成后再发布；公开资产仍仅为安装 EXE 与匹配的 `latest.yml`，不得删除旧版更新所需清单。
- 公开 Release 使用用户指定模板，标题为「红果短剧 v6.34」；正文源为 `docs/releases/release-notes.md`，独立草稿为 `docs/release-notes-v6.34.md`。尚未完成的真实验收不得写成通过。

## 6.33 发行

- 6.33（内部 `6.33.0`）整合 7 条 Dependabot 升级提案，React／ReactDOM 与 Vite／React 插件必须成组验证；Electron 使用已验证的 45.5.0。
- upload-artifact 7 保持显式 ZIP 格式，发布继续绑定成功标签源码、候选和确切提交；普通用户资产仍仅为 Windows x64 安装 EXE 与 `latest.yml`。
- 6.33 已正式发布，标签 `v6.33`，冻结源码 `b52a6943e135f8a6bacf2250fdbe9f145019e6e5`；验证、限制及逐条依赖处置见 `docs/release-6.33.md`。

## 6.32 发行

- 6.32（内部 `6.32.0`）已正式发布，标签 `v6.32`，冻结源码 `2bdcaacc872e5b838ad323c90c9e06ee24eb422b`；正式资产仅为 Windows x64 安装 EXE 与对应 `latest.yml`，旧版更新提示所需清单必须保留。
- 更新下载保持官方优先，GH-Proxy 的 `.org`／`.com` 仅为同服务备用端点；版本与清单仍走官方，安装包核验大小、SHA-256 和 SHA-512，不声称大陆实网速度或独立供应商容灾。
- 发行与真实更新验收边界见 `docs/release-6.32.md` 和 `docs/AUTO_UPDATE.md`；不把摘要失败防护当作安装中途自动回滚验收。

## 6.31 发行

- 6.31（内部 `6.31.0`）已正式发布，标签 `v6.31`，冻结源码 `282157bfc999e3a7d0b622ac537b048859a4e750`；首次启动默认使用浅色主题，已有浅色、深色及跟随系统偏好保持不变。
- 正式发行仅面向 Windows x64，发行回执见 `docs/release-6.31.md`。

## 6.30 发行

- 6.30（内部 `6.30.0`）已正式发布，标签 `v6.30`，冻结源码 `cc97f5c051c3bc324d629aa17c429188c73eb4ea`；范围、验证与限制见 `docs/release-6.30.md`。
- 本轮只改变视觉、布局、可访问交互反馈和安全检查，不改变播放取源、下载协议、内容授权范围或本地资料格式。
- 正式发行仅面向 Windows x64，Release 资产必须保持安装 EXE 与 `latest.yml` 一一对应；旧版更新提示边界按 `docs/AUTO_UPDATE.md` 执行。

## 6.28 发行目标

- 6.28（内部 `6.28.0`）为源码目标，修复红果在线播放「App：播放接口空响应」；范围、验证与限制见 `docs/release-6.28.md`。
- 播放取源必须同时使用 7.4.5.32 App 画像（`version_code=74532`、`preload/v1`、`dr_scene=preload`、`device_level=2`）与 Medusa 明文字段 21=312；仅改其一仍返回 HTTP 200 空正文。
- 播放接口行为再次变化时，先按单变量报文对照确认真实原因并记录，不得凭猜测修改签名常量或伪造取源成功。
- 播放验收使用随机真实红果分集，全程静音、独立临时目录，解密后整集静音解码通过才算验收；不得用公开预览代替完整分集结论。

## 视频测试素材与声音

- 用户于 2026-10-29 明确要求：测试视频须在红果短剧中随机选择并真实下载；禁止使用彩条视频测试。
- 播放、画中画、连播和自动删除验收必须使用上述真实下载素材，不得用彩条或测试图替代。
- 测试全程静音，不得让测试视频发出声音；开始播放前先确认静音状态。
- 使用独立测试资料和下载目录。自动删除只针对本轮测试下载，不影响正式应用的视频、账号或记录。
- 在项目内记录测试素材来源、步骤、结果和限制；不得记录登录凭据或带签名的媒体地址。

## 6.9 发行

- 6.9（内部 `6.9.0`）已正式发布，标签 `v6.9`，冻结源码 `65cf664da8e342a1b5114761faf45a9aab01d8df`，仅 Windows x64；状态与验证见 `docs/release-6.9.md`。
- 维护与文字导出任务必须登记到退出等待和更新安装保护；安装中拒绝新的维护操作。
- 部分分集响应不得缩短已知档案，匹配分集的访问状态仍应刷新。
- 只发布安装 EXE 与 `latest.yml`；真实解码测试素材随机从红果官网下载，全程静音，不将公开预览当成完整分集验收。

## 6.8 发行

- 6.8（内部 `6.8.0`）已正式发布，标签 `v6.8`，冻结源码 `ba3e5f8b43480ab9d6dba90d8689586f81da8532`；正式发行仅面向 Windows x64。
- 当前 `main` 已恢复 Windows x64 安装版的用户确认下载、SHA-512 校验和重启安装；开发／预览／便携版继续回退到发布页。v6.7 已发布安装包不改写，仍保持旧行为。
- 普通用户资产只包括 `hongguo-downloader-6.8-win-x64-setup.exe` 与 `latest.yml`；不发布便携包、blockmap、普通源码 ZIP 或 hash 清单。
- 发行、验证及限制见 `docs/release-6.8.md` 与 `docs/AUTO_UPDATE.md`；公开 Release 资产必须保持安装 EXE 与 `latest.yml` 一一对应。

## 6.7 发行

- 6.7（内部 `6.7.0`）已正式发布，标签 `v6.7`，冻结源码 `6b76b6313e7f2cb9ad5aeeb04a9955e9eb19b99d`；正式发行仅面向 Windows x64。
- 本轮修复下载目录误识别防护、退出保存安全、播放卡顿恢复与切集首帧保护，以及 Ctrl+K 搜索。
- 普通用户只需下载 NSIS Windows x64 安装 EXE；Release 另附一个 `latest.yml` 更新元数据（旧版安装版内置的 electron-updater 下载更新前必须先取该文件，删除会导致 6.6 等旧客户端应用内更新失败）。GitHub 自动 Source code 快照由平台生成并保留，不发布便携包、普通源码 ZIP、blockmap 或 hash 清单。GPL FFmpeg/x264 对应源码归档作为许可证文档放入安装目录，不另列为下载资产。
- 已发布的 v6.7 安装包仍仅自动提醒并打开 GitHub 下载页；v6.8 Windows x64 安装版已恢复用户确认下载、SHA-512 校验和重启安装，开发/预览/便携版继续回退到发布页。真实客户端跨版本升级仍按 `docs/AUTO_UPDATE.md` 的边界单独记录。
- 历史 v6.0–v6.6 Release、标签与每个版本现有安装 EXE 保留；v6.6 对应源码附件已恢复；v6.0–v6.5 历史附件精简仍须校验安装包内的媒体二进制与对应源码版本一致。
- 发行、验证及限制见 `docs/release-6.7.md`。

## 4.5 发行

- 发现页“换一批”沿当前来源和分类的真实分页；不打乱来源榜单。
- 真人剧、漫剧、AI剧及题材按钮重复点击也需换批；仅四个热播榜保持热度顺序。
- 本轮发行、验证及限制见 `docs/release-4.5.md`。

## 4.6 发行

- 4K 与宽窗口自适应排版，不按分辨率自动放大界面。
- 默认缩放100%；仅用户手动调整后保存偏好。海报大小单独保存。
- 本轮发行、验证与限制见 `docs/release-4.6.md`。

## 4.7 发行

- 下载恢复以真实任务状态为准；手动重试允许重新提交，自动恢复保持防循环。
- 自带画中画在主窗口所在显示器右下角显示并聚焦；本地媒体流支持取消和拖动。
- 本轮发行、验证与限制见 `docs/release-4.7.md`。

## 4.8 发行

- 自动在线播放按1080P、720P、兼容片源有界尝试，保留进度和暂停状态；手动固定画质不自动降级。
- 解码问题保留当前档的兼容转码及一次缓存重建，再尝试低档；切集和手动重试重新优先1080P。
- 本轮发行、验证与限制见 `docs/release-4.8.md`。

## 4.9 发行目标

- 整合老电脑 H.264 优先播放与 Mac Dock 图标保持修复；不通过改变整个应用进程类型来实现小窗跨桌面显示。
- 4.9 已正式发布；正式下载、验证与限制见下方发行文档。
- 开发、验证与限制见 `docs/release-4.9.md`。

## 5.0 发行

- 观看记录检测范围与隐藏低季偏好持久保存。
- 明确季号归组；模糊关系仅提示，不进入隐藏、批量归组、红点或系统通知。
- 5.0 已正式发布；正式下载、验证与限制见 `docs/release-5.0.md`。

## 5.1 发行

- 「红果账号」移至「下载管理」下方；「设置」保留在底部。
- 对外更新说明：修复了已知问题
- 5.1 已正式发布；正式下载、验证与限制见 `docs/release-5.1.md`。

## 5.2 发行

- macOS 只恢复普通主窗口位置、大小及所在显示器；特殊状态不覆盖普通窗口记录，启动总是普通窗口。
- 原显示器缺失时使用默认位置和大小；同屏可用区域缩小时约束至屏幕内。
- 5.2 已正式发布；正式下载、验证与限制见 `docs/release-5.2.md`。

## 5.3 发行

- 下载到 NAS 直接使用用户选择的已挂载目录，视频、封面、简介与 NFO 同层保存。
- 规范分集命名，已有视频安全复用、缺失资料补齐，不覆盖冲突文件。直接 NAS 视频跳过看完自动删除。
- 5.3 已正式发布；未替换本机正式安装。
- 发行、验证及限制见 `docs/release-5.3.md`。

## 5.4 发行

- 播放模型请求按最终主机、query、POST 正文与时间戳签名；重试与设备更新后重新计算签名。
- 5.4 已正式发布；冻结源码与三端验证回执见 `docs/release-5.4.md`。未替换本机正式安装。


## 6.6 发行（历史记录）

- 修复浅色模式下外观与海报大小下拉框仍残留深色样式的问题；深色 Cyber HUD 输入样式仅在深色主题启用。
- 6.6 已正式发布，标签 `v6.6`，冻结源码 `1c05226a098fbfd65a44234135c64e6798daf5de`；仅发布和维护 Windows x64。
- 源码 Test、Windows x64 release candidate 与统一发布流水线均成功，GitHub Release 共 8 项资产；验证与限制见 `docs/release-6.6.md`。

## 6.5 发行

- 设置页增加分类锚点导航与关键词搜索；窄窗口播放页低频操作收进“更多”菜单。
- 下载管理增加选中任务工具栏：批量停止、重试、删除与取消选择，删除前确认。
- 观看记录增加逐条选择、全选当前列表、跨筛选保留选择和批量移除；批量移除只清理观看记录，不删除视频、下载任务或本地剧库。
- 复核 Dependabot 告警为零，保持 6.4 已完成的依赖安全升级与本地媒体协议防护。
- 6.5 已正式发布，标签 v6.5；源码 Test、Windows x64 候选和发布流水线均成功，Release 共附 8 项资产。冻结源码 aece55a47fcbf0afa95e7b4c2bc5019c42f738b5。
- 发行、验证及限制见 docs/release-6.5.md。

## 6.4 发行

- 播放交互升级：双击画面进出全屏并保留播放状态；空格短按播放／暂停、长按临时 2 倍速（松开恢复）；音量、静音与偏好倍速跨剧与重启记忆。
- 切集与自动连播保留上一集最后一帧，直到新片源首帧真正上屏，消除黑屏／白屏闪烁。
- 已完整下载的本集可用系统为 MP4 设置的默认播放器打开（越权校验：必须是本剧已登记的完整 MP4）。
- 取源修复：未加密片源不再被误判缺少密钥；仅提供 ByteVC2 编码的剧集给出明确提示。
- 依赖与安全加固：joi/follow-redirects/fast-uri/undici 漏洞升级；本地媒体协议保持随机不可猜地址与后缀白名单。
- 界面全面升级为 Cyber HUD 视觉体系（深空流光视窗边缘、霓虹外发光、玻璃拟态、能量进度条）。
- 6.4 已正式发布，标签 v6.4；发行、验证及限制见 docs/release-6.4.md。

## 6.3 发行

- 修复「更新日志」页偶发无法加载：读取增加匿名配额保护（TTL 缓存、ETag 条件请求、限速不重试）与磁盘缓存回退；回退时展示上次同步内容并标注时间。
- 6.3 已正式发布，标签 v6.3；Windows 安装包与便携 zip 随 Release 发布（精简形态，沿用 6.2 资产先例）。未替换本机正式安装。
- 发行、验证及限制见 docs/release-6.3.md。

## 6.2 发行

- 自 6.2 起仅发布和维护 Windows x64，macOS 不属于发行范围；历史多平台发行记录保留。
- 选集页同系列跨季切换：同来源、同剧名基名完全匹配才归组；发现页与「搜索与下载」页均可切季。
- 6.2 已正式发布，标签 v6.2；Windows 安装包与便携 zip 随 Release 发布。未替换本机正式安装。
- 发行、验证及限制见 docs/release-6.2.md。

## 6.1 发行

- 「更新日志」页：检测更新上移，下方为逐版本更新说明（实时拉取本仓库 Releases）；公告系统整体移除（横幅/设置/服务/数据）。
- 应用内更新与公告源补全切换至本仓库（更新下载 feed、检查 API、重定向正则、发布页兜底）。
- 6.1 已正式发布，标签 v6.1；Windows 安装包与便携 zip 随 Release 发布；Mac 产物待补。未替换本机正式安装。
- 发行、验证及限制见 docs/release-6.1.md。

## 6.0 发行

- 6.0 为二次开发版首个公开版本，发布于 yuchen0x1/HongGuo-PC，标签 v6.0；应用内检测更新指向本仓库。
- Windows 无边框自定义标题栏与新版应用图标；拖动区几何隔离、窗口状态延迟 120ms 切换是本机硬约束。
- 搜索跨来源同名去重合并；内置六采集源（金鹰/海盗/硕博默认开，暴风/360/旺旺默认关）。
- 侧栏「更新日志」页整合公告通知与检测更新；设置页对应块移除。
- Windows 安装包与便携 zip 已随 Release 发布；Mac 产物未构建（需 Mac 机器），未替换本机正式安装。
- 发行、验证及限制见 docs/release-6.0.md。

## 5.5 发行

- NAS 删除前校验挂载与任务位置；停止和暂停先持久化，再取消运行资源。
- 不再新建分集 NFO，保留整剧资料与隐藏身份索引，旧 NFO 兼容保留。普通下载可附带整剧资料；NAS 可自动创建剧名目录。
- 本集小红心及收藏明确标注本机保存；当前集评论只展示实际公开数据。
- 播放取源使用独立匿名身份；缺加密元数据时只尝试经身份、完整时长、实际尺寸、加密与地址校验的一次备用接口。
- 5.5 已正式发布；Mac 已签名、公证与装订，Windows 构建未运行测试。未替换本机正式安装。
- 发行与验证边界见 `docs/release-5.5.md`。
