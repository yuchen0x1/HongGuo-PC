# HongGuo 平台支持矩阵

更新日期：2026-12-30（北京时间）。
当前正式版本 **6.57**（`6.57.0`，2026-12-30 发布，冻结源码 `79bd329e`，Windows x64 安装器 `hongguo-downloader-6.57-win-x64-setup.exe`，157,221,388 字节，SHA-256 `17366fa7…8cd1`）；上一正式版 6.56（`a37c5186`）与 `latest.yml` 历史资产保留，`v6.54` 失败标签不移动。6.57 为维护与安全版本：修复重复 `overrides` 键丢失依赖锁定、更新锁文件（全树审计 0 漏洞）、修复 Android 播放页分集信息竞态；桌面端运行时逻辑未改，6.56→6.57 应用内更新 `52758958497` 通过。**跨平台实施 Wave 1 的其他真实工件仍以预发布 `v6.56-beta.2` 发布**（Linux AppImage/deb、Web/PWA、Docker 镜像、Android 3 个 debug APK），均为候选、非正式支持。6.57 同提交 main Test `52755738873`、Platform artifacts `52755738718`、CodeQL `52755738732`、标签 Test `52756603070`、Windows 候选 `52756603196`、受控发布 `52758492645`、README 同步 `52758618078` 均成功。回执见 [release-6.57.md](release-6.57.md) 与 [release-6.56.md](release-6.56.md)。
规则来源：[平台路线图](platform-roadmap.md) · [跨平台架构](cross-platform-architecture.md) · [S3 升级计划](modern-cinema-upgrade-plan.md)。

本矩阵记录**真实验收状态**，不是宣传页。未达到“正式支持”的平台不得在 README、界面、发行说明或对话中表述为已支持。**可编译不等于正式支持；能启动不等于功能完成。**

## 1. 阶段定义（严格递进）

| 阶段 | 进入条件（必须同时满足） | 不代表 |
| --- | --- | --- |
| 未开始 | 当前周期没有平台实现与构建产出；可有调研文档 | 任何支持承诺 |
| 开发中 | 已有平台代码/原型/分支在推进，但尚无可重复构建产物，或尚未通过安装/启动检查 | 可交付 |
| 可构建 | 从干净源码可重复产出该平台安装/运行工件，构建记录与提交绑定 | 可安装、可用 |
| 可安装 | 目标平台（或明确登记的等效环境）完成安装/解压、启动检查，能进入主界面且无阻断错误 | 核心功能可用 |
| 基础功能通过 | 在可安装基础上，内容浏览/搜索、播放、下载（平台支持时）、本地数据读写与迁移等核心链路通过检查；不含完整设备与异常矩阵 | 完整验收、正式支持 |
| 完整验收 | 该平台要求的全部能力（触屏/遥控器/车载安全/后台/通知/权限/同步/离线/多设备/性能等）在真实设备或平台等效环境通过，且限制已记录 | 已公开发布 |
| 正式支持 | 新平台首次进入须完成完整验收，并通过该平台正式分发渠道（安装包/商店/镜像/部署文档）发布；有更新与问题处理路径；矩阵证据与发行回执齐全。既有正式发行平台（Windows x64）保留正式支持，同时逐项标注已知验收缺口 | 其他平台也支持；所有分项均通过 |

**能力标记**：`通过` = 有证据通过；`部分` = 仅覆盖部分场景/存在边界；`未开始`/`未实现` = 尚无实现；`未单独验证` = 共用源码/工件但无目标系统对应证据；`不适用` = 平台政策/能力不要求或该形态无此能力（须说明）；`是/否` 用于发布列。`部分`、`共用工件` 都不能代替目标系统功能 `通过`。本表“同步”专指 HongGuo Sync；官方账号进度单列说明，避免混淆。

**既有正式发行平台的处理**：Windows x64 已是公开正式发行平台，其“正式支持”表示当前实际对外发布并承担支持，不等于所有验收项都已“通过”。矩阵必须同时保留其未覆盖项（例如 Windows 10 缺独立实机验收、6.53 未做安装版逐集实播），不得把这些项写成 `通过`。除既有 Windows 平台外，其他平台首次进入“正式支持”前必须先完成“完整验收”。

## 2. 状态总表

| 平台 | 当前阶段 | 路线图 | 正式发布 | 当前说明 / 下一步 |
| --- | --- | --- | --- | --- |
| Windows 11 x64 | 正式支持 | P0 | 是（v6.57） | 当前正式支持范围；与 Windows 10 共用 win-x64 NSIS 安装包。6.57 桌面运行时逻辑与 6.56 相同，仅依赖/Android 源码修复与文档；6.56→6.57 应用内更新已验证。 |
| Windows 10 x64 | 正式支持 | P0 | 是（同一安装包 v6.57） | 与 Windows 11 共用安装包，属官方支持范围；但**缺独立 Windows 10 实机验收登记**，属于既有证据缺口；不得把 Windows Server CI 当 Win10 实机。 |
| Linux · Ubuntu | 可安装（仅 Ubuntu x64 CI 环境） | P1 | 否 | CI `52548201661` 已构建 AppImage + deb x64（不含 FFmpeg），deb 安装后 `/usr/bin/hongguo` 启动并显示「红果短剧」主窗口；以 `v6.56-beta.2` 预发布候选提供，播放/下载/迁移/Wayland/密钥环/实机未验证。 |
| Linux · Debian | 未开始 | P1 | 否 | 在 Ubuntu 路径稳定后验证稳定版依赖与库版本跨度；本轮无独立目标/验证。 |
| Linux · Fedora | 未开始 | P1 | 否 | 需验证 Wayland、SELinux、媒体与托盘。 |
| Linux · Arch Linux | 未开始 | P1 | 否 | 滚动发行兼容性与分发方式（如 AUR）待评估。 |
| Linux · 其他适配发行版 | 未开始 | P1 | 否 | 逐个登记，不做“所有 Linux”笼统承诺。 |
| macOS · Intel | 开发中 | P2 | 否 | 1.1.9–6.1 曾发布；6.2 起退出正式发行。保留 mac 配置并新增手动未签名打包 CI 开关；本机未构建、未签名/公证/实机。 |
| macOS · Apple Silicon | 开发中 | P2 | 否 | 同上；需 Developer ID 签名、公证、双架构 FFmpeg 与实机回归。配置不等于支持。 |
| Android 手机 | 可构建（debug APK） | P3 | 否 | 2026-12-30 本机 `:app:assembleDebug` 产出 `app-debug.apk`（13,578,122 字节，SHA-256 `B7F0E441…ED34FD3`，aapt2 校验通过）；`:core:test` 21/21、`:app:testDebugUnitTest` 7/7 通过；MediaController 已接 PlaybackService 并在详情就绪后准备媒体项，但**未 adb 安装、未真机/模拟器运行、无真实上游播放、无 release 签名**。 |
| Android 平板 | 可构建（debug APK） | P3 | 否 | 同一 `:app` APK 含宽度断点/双栏源码；未安装、未实机。 |
| Android 折叠屏 | 可构建（debug APK） | P3 | 否 | 同一 `:app` APK 含 `rememberSaveable` 状态保持源码；未安装、无折叠屏实机。 |
| iPhone | 开发中 | P4 | 否 | `clients/apple/Apps/iOS` SwiftUI+AVPlayer 源码脚手架；**未编译、未签名、未上架**；Node/FFmpeg、后台音频与下载限制仍待验证。 |
| iPad | 开发中 | P4 | 否 | 同一 iOS 脚手架含分栏源码；未编译、无 iPad 实机/多窗口验收。 |
| HarmonyOS（Android 兼容版本） | 未开始 | P6 | 否 | 旧版 Android 兼容路径仍待盘点；`clients/harmony` 不覆盖兼容版本。 |
| HarmonyOS NEXT / 纯血鸿蒙 | 开发中 | P6 | 否 | `clients/harmony` ArkTS/ArkUI 源码脚手架；**未编译、未上真机、未上架**；媒体/后台/安全存储 API 未验证。 |
| Android TV | 可构建（debug APK） | P5 | 否 | `clients/android` `:tv:assembleDebug` 产出 `tv-debug.apk`（10,947,575 字节，LEANBACK_LAUNCHER，aapt2 通过）；**未安装、未遥控器/实机验证**。 |
| Google TV | 可构建（debug APK） | P5 | 否 | 共享 `:tv` APK；商店/设备未验证。 |
| Apple TV（tvOS） | 开发中 | P5 | 否 | `clients/apple/Apps/tvOS` SwiftUI 焦点首页源码脚手架；**未编译、未上架**。 |
| Amazon Fire TV | 可构建（debug APK） | P5 | 否 | 共享 `:tv` APK；Amazon 渠道/遥控器差异未验证。 |
| Android Automotive OS | 可构建（占位 debug APK） | P7 | 否 | `clients/android` `:automotive:assembleDebug` 产出 `automotive-debug.apk`（22,414,811 字节，MainActivity `exported=false`、无应用权限），**仅驻车安全门骨架、无视频播放器、无视频类别**，未安装/未验；类别/OEM/UX 政策审核未通过前不发布。 |
| Web 浏览器 | 可构建 | P8 | 否 | `web/` React+Vite：70 单测 + 49 项构建/静态检查；CI `52548201661` 在无头 Chromium 用 ffmpeg 真实 MP4 验证解码、播放推进与进度落盘；未覆盖完整浏览矩阵、多浏览器/真机验收，无本地下载、未接 Sync。 |
| PWA | 可构建 | P8 | 否 | manifest/service worker/图标随 Web 构建产出并静态检查；未在真机/浏览器安装与离线验证。 |
| Docker | 可构建 | P9 | 否 | CI `52548201661` 已构建 `hongguo-server:ci` 镜像并启动容器，`/api/health` 通过；服务端 28 项测试通过；无服务端下载/转码、无内置 TLS/限流/多用户，NAS 套件未验证。 |
| NAS 私有部署 | 开发中 | P9 | 否 | 仅 Compose 模板与部署文档；无 NAS 实机/套件；当前桌面“下载到 NAS”仍是挂载目录导出，不是本产品。 |
| HongGuo Sync（同步服务/协议） | 开发中 | P10 | 否 | JS 参考实现：协议/冲突/客户端引擎/单命名空间服务端，60 项测试通过，含 180 天双条件墓碑、快照重基、幂等、撤销；**未接入任何客户端界面，无 TLS/限流/多用户，原生端未消费完整夹具**，不宣称可用。 |
| 智能手表 | 不开发 | — | 否 | 明确不在开发范围，不纳入路线图承诺。 |

> 阶段说明（6.56 Wave 1）：升级到「可构建」的依据是同提交 CI 或本机真实构建记录与工件校验（Linux AppImage/deb、Web 构建、Docker 镜像、Android debug APK）；升级到「可安装」仅指 Linux Ubuntu CI 环境 deb 安装并出现主窗口。**这些工件仅作为 `v6.56-beta.2` 预发布候选提供，未在真实用户设备完成播放/下载/迁移/同步验收，均不构成正式支持**；iOS/tvOS/HarmonyOS 仍停留在源码与 22 项静态契约门禁，未编译。6.57 未生成新的非 Windows 工件，Android 源码增量（详情就绪门控、`:app` 7 项测试）仅随 `v6.57` 源码提供。

## 3. 验收明细表

说明：`已实现` 指平台客户端/服务代码已达到可运行实现；`可构建` 指可重复产出工件；其余列按第 1 节定义。

| 平台 | 已实现 | 可构建 | 可安装 | 启动检查 | 播放检查 | 下载检查 | 数据迁移 | 同步 | 真实设备验收 | 正式发布 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Windows 11 x64 | 通过 | 通过 | 通过 | 通过 | 部分（历史线路验证；6.56/6.57 无安装版逐集实播） | 通过 | 通过 | 未接入界面（6.56 有 JS 参考实现；官方进度另列） | 部分 | 是（v6.57） |
| Windows 10 x64 | 通过（共用源码） | 通过（共用工件） | 未单独验证 | 未单独验证 | 未单独验证 | 未单独验证 | 未单独验证 | 未接入界面（官方进度能力共用源码，未单独实测） | 未单独登记 | 是（同一安装包 v6.57，既有支持范围） |
| Linux · Ubuntu | 部分（Electron 共用桌面源码 + `build:linux`） | 通过（CI `52548201661` 产出 AppImage + deb x64） | 通过（CI 安装 `dist/*.deb` 到 `/usr/bin/hongguo`） | 部分（Xvfb 中主窗口「红果短剧」可见；非实机桌面） | 未开始 | 未开始 | 未开始 | 未接入界面 | 未开始（无 Ubuntu 实机） | 否 |
| Linux · Debian | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 否 |
| Linux · Fedora | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 否 |
| Linux · Arch Linux | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 否 |
| Linux · 其他适配发行版 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 否 |
| macOS · Intel | 部分（保留 Electron mac 配置与手动未签名打包工作流） | 未开始（本机未构建） | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未接入界面 | 未开始 | 否 |
| macOS · Apple Silicon | 部分（同上） | 未开始（本机未构建） | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未接入界面 | 未开始 | 否 |
| Android 手机 | 部分（Kotlin+Compose+Media3；MediaController 连接 PlaybackService；本机进度续播/后台采样；`:core:test` 21/21、`:app:testDebugUnitTest` 7/7） | 通过（2026-12-30 本机源码副本构建，`app-debug.apk` 经 aapt2 校验） | 未开始（未 adb install） | 未开始 | 未开始（无设备与真实上游，未验真实分集解码/后台媒体控制） | 未开始 | 未开始 | 未接入界面 | 未开始 | 否 |
| Android 平板 | 部分（同 `:app`，含宽度断点源码） | 通过（同 `:app` debug APK） | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未接入界面 | 未开始 | 否 |
| Android 折叠屏 | 部分（同 `:app`，含状态保持源码） | 通过（同 `:app` debug APK） | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未接入界面 | 未开始 | 否 |
| iPhone | 部分（SwiftUI+AVPlayer 源码脚手架） | 未开始（未编译、无构建） | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未接入界面 | 未开始 | 否 |
| iPad | 部分（同 iOS，含分栏源码） | 未开始（未编译、无构建） | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未接入界面 | 未开始 | 否 |
| HarmonyOS（Android 兼容版本） | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 否 |
| HarmonyOS NEXT / 纯血鸿蒙 | 部分（ArkTS/ArkUI 源码脚手架） | 未开始（未编译、无 HAP） | 未开始 | 未开始 | 未开始 | 未开始 | 未开始 | 未接入界面 | 未开始 | 否 |
| Android TV | 部分（`:tv` Compose for TV 源码） | 通过（本机 `:tv:assembleDebug` 产出 `tv-debug.apk`，aapt2 校验） | 未开始 | 未开始 | 未开始 | 不适用 | 未开始 | 未接入界面 | 未开始 | 否 |
| Google TV | 部分（共享 `:tv` 源码） | 通过（同 `:tv` debug APK） | 未开始 | 未开始 | 未开始 | 不适用 | 未开始 | 未接入界面 | 未开始 | 否 |
| Apple TV（tvOS） | 部分（tvOS SwiftUI 源码脚手架） | 未开始（未编译、无构建） | 未开始 | 未开始 | 未开始 | 不适用 | 未开始 | 未接入界面 | 未开始 | 否 |
| Amazon Fire TV | 部分（共享 `:tv` 源码） | 通过（同 `:tv` debug APK） | 未开始 | 未开始 | 未开始 | 不适用 | 未开始 | 未接入界面 | 未开始 | 否 |
| Android Automotive OS | 部分（仅驻车安全门骨架，无播放器） | 通过（`:automotive:assembleDebug` 占位 debug APK，aapt2 校验） | 未开始 | 未开始 | 未开始（无播放器） | 不适用 | 未开始 | 未接入界面 | 未开始 | 否 |
| Web 浏览器 | 部分（React 8 视图/本地存储/构建通过） | 通过（本机与 CI `52548201661` 均构建 `dist-web`） | 不适用（浏览器访问，未发布在线地址） | 部分（CI 无头 Chromium 加载播放页并渲染标题） | 部分（CI ffmpeg 真实 MP4 解码、播放推进、进度落盘；非真实内容/多浏览器矩阵） | 不适用（不提供本地下载） | 未开始 | 未接入界面（客户端引擎存在，Web 未接） | 未开始 | 否 |
| PWA | 部分（manifest/SW/图标，静态检查通过） | 通过（随 Web 构建产出） | 未开始（未真机安装） | 未开始 | 未开始 | 不适用 | 未开始 | 未接入界面 | 未开始 | 否 |
| Docker | 部分（无头服务 28 项测试通过；镜像定义已写） | 通过（CI `52548201661` 构建 `hongguo-server:ci`） | 不适用（容器运行，未发布镜像仓库） | 部分（CI 容器内 `/api/health` 通过） | 不适用（无头服务） | 未开始（未实现） | 未开始 | 部分（单命名空间原型 + 17 项 e2e，无多用户/TLS/限流） | 未开始 | 否 |
| NAS 私有部署 | 部分（Compose 模板与部署文档） | 未开始 | 未开始 | 未开始（无 NAS 实机） | 不适用（服务端） | 未开始 | 未开始 | 未接入（依赖容器部署） | 未开始 | 否 |
| HongGuo Sync | 部分（JS 参考实现与测试，60 项通过） | 不适用（随源码分发，无独立工件） | 不适用 | 部分（单测与本地 HTTP e2e，非部署实例） | 不适用 | 不适用 | 部分（快照重基/409/墓碑/幂等自动化验证，无真实客户端迁移） | 部分（参考实现自测通过，未接入客户端、无 TLS/限流/多用户） | 未开始 | 否 |

> 阶段说明（6.56 Wave 1）：`通过` 仅对应已登记的构建/安装/自动化验收证据（CI 工件、aapt2 校验、无头 Chromium 真实 MP4 解码、容器健康检查）；所有 `部分` 与 `未开始` 均不代表目标平台功能验收通过。Android 当前源码已接通播放页与后台 MediaSession，并有进度规则/身份门控测试；三个 APK 仍是 debug 签名、只在本机编译并校验，**未 adb 安装、未真机运行、未做真实上游内容播放验收**，本次源码变更未发布到 `v6.56-beta.2`；Linux 仅 Ubuntu CI 安装启动，AppImage 未实跑。TV 的“下载检查”标为不适用仅表示 TV 端需求以播放、选集、账号与同步为主（见路线图 P5），并非否定服务端下载能力；若后续为 TV 增加下载，须更新本表。Docker/NAS 的播放检查指服务端不承担界面播放，播放由连接的 Web/原生客户端完成；其媒体处理能力需另设检查项，不得据此写成“已验收”。

## 4. 当前证据与边界（按平台组）

### Windows x64（唯一正式支持）

- **当前发行**：6.56，`v6.56`，冻结源码 `a37c5186ea5505cdde096d80137eeae504ce2a98`；安装器 `hongguo-downloader-6.56-win-x64-setup.exe`，157,217,203 字节，SHA-256 `e0fd9119b1b3f23cc70696a40c93b96c42c3d1aa830f204d18f65095c753e1c6`；EXE 未签名。回执见 [release-6.56.md](release-6.56.md)。上一正式版 6.55 见 [release-6.55.md](release-6.55.md)。
- **6.55 CI / 回归**：同提交标签 Test `52298406495`、Windows 候选 `52298406462` 成功（840 单元测试、129 项平台检查含边界守卫 77 文件/38 冻结/26 规则用例、安装载荷逐字节、首启浅色、隔离安装、同版本重装、6.53.0→6.55.0 真实安装器升级）；发布 `52300241990`、README 同步 `52300373934`、6.53→6.55 真实应用内更新 `52300421252` 成功。
- **历史发行**：6.53，`v6.53`，冻结源码 `ca3ce26`（Test `51956400422`、Windows 候选 `51956400462`、发布 `51957902059`）；`v6.54` 冻结于 `bc4819a`，因 Windows 候选 `52115794321` 路由检查 CRLF 失败未发布。
- **6.56 发行（Wave 1）**：产品版本 `6.56.0`，Windows 桌面运行时逻辑与 6.55 相同；标签 Test `52548269755`、Windows 候选 `52548269727`、受控发布 `52646260986`、README 同步 `52646371328`、6.55→6.56 真实应用内更新 `52646741512` 均成功，旧版用户能收到更新提示。跨平台候选工件（Linux AppImage/deb、Web/PWA、Docker 镜像、Android 3 个 debug APK）以预发布 `v6.56-beta.2` 发布，非正式支持。详见 [release-6.56.md](release-6.56.md)。
- **播放边界**：6.55 未新做安装版逐集实播，也未在曾发生显卡冻结的实机复测 GPU 安全模式；S2.2 源码窗口真实分集片段检查仅见升级计划第13节，不替代安装版实播。仅 ByteVC2 分集不支持；播放能力仍按线路与分集逐集判断。Win11 播放列写“部分”，Win10 无独立实测写“未单独验证”，不因共享包写“通过”。
- **真实设备验收**：6.55 在独立 Windows runner 完成隔离安装、重装、6.53→6.55 安装器升级与应用内升级；未做真机人工拖动、整集播完/自动连播、声音输出；Windows 10 缺独立实机登记。故真实设备列为“部分”/“未单独登记”。
- **同步**：HongGuo Sync 未接入桌面界面；6.56 的 JS 参考实现不改变这一点。6.47 起的官方红果账号进度读取/上传是独立来源能力；不支持同步本机收藏/设置/下载元数据，也不占用 Sync 的“部分通过”。
- **数据迁移**：6.53.0→6.55.0 真实安装器升级与应用内更新隔离资料保留已验证（设置、标记/localStorage 等）；`data.json.bak` 恢复机制已有回归；该证据不自动覆盖 Win10 或所有旧版本组合。
- **源码后续**：S2.1/S2.2（`a865fd8`）的 12 个 `src/ui` 组件、独立详情、首页/发现接入随 6.55 发行；升级计划第 13 节保留 839 单元 + 128 平台检查、47 GUI + 6 播放检查的历史记录。6.56 已新增 `src/core`、`src/services`、`src/platform/{contracts,electron}` 与迁移前静态守卫，但**尚未接入现有桌面界面**（S3 页面迁移时逐步启用）；守卫只是静态门禁，不证明业务层已服务化。

### macOS

- macOS 曾有正式历史发行（arm64 / x64），历史回执见 [平台发行记录](release-platforms.md)；6.0/6.1 的待补/未构建资产不当作已发布，自 6.2 起不再维护或发行。
- 6.56 保留 `build:mac`/`mac` 构建配置，新增手动触发的未签名打包工作流（`platform-artifacts` 的 `macos-desktop`，仅 `workflow_dispatch` 且 `build_macos=true` 使用 macOS runner 并需联网构建 FFmpeg）；常规 push/PR 的 13 项静态配置检查在 Ubuntu 运行（CI `52548201661` 通过），避免 macOS 公共队列排队取消。本机未构建、未签名/公证、未在目标架构实机回归，不得据配置推断“可构建”。

### Linux

- 6.56 新增 `build:linux`（AppImage/deb x64，不内置 FFmpeg）、`build.linux` 配置与 `platform-artifacts` 的 `linux-desktop` CI job，并新增 [linux-desktop-build.md](linux-desktop-build.md)。CI `52548201661` 产出 AppImage + deb，并以预发布 `v6.56-beta.2` 提供（非正式支持）；同 job 安装 deb 后 `/usr/bin/hongguo` 在 Xvfb 中启动，`xdotool` 观测到「红果短剧」主窗口（第 4 次探测），构成 Ubuntu x64 CI 环境的安装与启动冒烟证据。
- 未验证：Ubuntu 真实桌面/物理机、Wayland/X11 交互、托盘、密钥环、FFmpeg/媒体播放、字体、下载与更新；AppImage 未单独启动；Debian/Fedora/Arch/其他版本保持“未开始”。进入“基础功能通过”须在真实发行版完成浏览/播放/下载/迁移验证。

### Android / iOS / TV / HarmonyOS / 车载

- **Android 系（本机真实编译核验）**：`.local/toolchains/` 内 JDK 21.0.13.1+2、Gradle 8.9、Android SDK 35 / build-tools 35.0.0；2026-12-30 `scripts/check-android-build.cjs` 将源码复制到普通文件验证目录、关闭 Gradle build cache 后成功执行。`:core:test` **21/21**、`:app:testDebugUnitTest` **6/6**；三 APK 经 `aapt2 dump badging/xmltree` 核验：`app-debug.apk`（13,578,122 B，`com.hongguo.android`，LAUNCHER + PlaybackService）、`tv-debug.apk`（10,947,575 B，`com.hongguo.tv`，LEANBACK_LAUNCHER）、`automotive-debug.apk`（22,414,811 B，`com.hongguo.automotive`，MainActivity `exported=false`、无应用权限、无播放器）。播放器已接入后台 MediaSession 与本机进度读写；**未 adb 安装、未真机/模拟器运行、未验真实上游分集播放/通知/耳机/蓝牙控制、无 release 签名**。APK 保留在 `.local/analysis/android-build/apks/`，本次源码改动未发布。
  - **未做**：`adb install`、真机/模拟器运行、真实上游内容播放验收、release 签名与商店上架、跨语言 conformance 夹具在 Kotlin 端执行、`AutomotivePolicy` JVM 单测；TV Banner 仍为 vector 占位。阶段仅到「可构建（debug APK）」。
- **Apple / HarmonyOS（源码 + 静态契约门禁）**：`clients/apple`（Swift Package `HongGuoCore` + iOS/tvOS SwiftUI，34 个 XCTest）、`clients/harmony`（ArkTS/ArkUI Stage 模型）、`clients/README.md`；`scripts/check-native-apple-harmony.cjs` 由 12 增至 22 项，动态比对 `src/core` 与 `conformance/sync`，修复 locale 大小写、UTF-16 排序、下载/观看模型、19 个错误码等 7 处跨语言不一致。**本机无 Xcode/Swift/DevEco，未编译、XCTest 未运行、未安装、未真机、未上架**，原生端未消费 conformance 夹具；阶段仍为「开发中」。
- `docs/android-guest-playback-assessment.md` 仅研究社区实现与播放差异，不构成实现或支持。HarmonyOS Android 兼容版本仍未开始。

### Web / PWA / Docker / NAS

- 6.56 新增 `web/` React+Vite 原型（8 个视图、本地资料库/进度/设置、响应式布局、hash 路由、PWA manifest/service worker/图标；70 项单测 + 49 项构建/PWA/静态检查）。`scripts/check-web-acceptance.mjs` 用 ffmpeg 生成真实 H.264/AAC MP4，经无头服务端与同构建 `dist-web` 在 CI `52548201661` 的无头 Chromium 中验证：320x180、2.00s 视频真实解码、`video.play()` 推进至 0.56s、localStorage 进度落盘、标题渲染。未在真实浏览器矩阵/手机人工验收，未使用真实上游内容，Web 未接 Sync、无本地下载、HLS 仅限浏览器原生支持。
- 6.56 新增 `server/` 无头服务端（Node 22 HTTP：`/api/health`、内容/播放 API 包装、静态托管与安全头、`/api/sync*` 挂载；28 项测试与 17 项同步 e2e 通过；本机真实 HTTP 冒烟健康检查/静态/同步鉴权/路径穿越防护）。上游搜索在本机返回 HTTP 444，真实内容与媒体未验证；服务端仅单命名空间单用户参考实现，无内置 TLS/限流/多用户，无服务端下载/转码。
- 新增 `Dockerfile`、`docker-compose.yml`、`.dockerignore` 与 [docker-nas-deployment.md](docker-nas-deployment.md)。本机无 Docker，但 CI `52548201661` 的 `web-and-docker` 已构建 `hongguo-server:ci` 镜像并启动容器，`/api/health` 返回 `ok:true`、`status:"ok"`（第 2 次探测）；镜像仅作为 CI 产物，未推送镜像仓库、未部署 NAS。Dockerfile 因 Windows 生成的 lock 缺少 Linux 可选依赖而改用 `npm install --no-package-lock`，不影响主仓库锁文件门禁。
- 桌面版“下载到 NAS”仍是挂载目录导出功能（见 [nas-download.md](nas-download.md)），不是 NAS 私有部署，也不计入 P9 进度。

### HongGuo Sync

- 6.56 新增参考实现：`src/core/sync`（协议校验、确定性冲突解决、离线队列/游标/墓碑/快照重基客户端引擎）、`server/sync`（单命名空间单用户 HTTP 服务）、`conformance/sync`（JS 参考实现消费的夹具，原生端未验证）；60 项测试通过（43 项核心 + 17 项真实 HTTP e2e）。`dataVersion` 由服务端单调分配；墓碑 180 天且全部未撤销设备 `ackCursor` 达到墓碑版本才回收（`activeWindowMs` 仅保留配置，不静默移除设备）；`since < compactionFloor` 返回 409 `CURSOR_EXPIRED`，客户端快照重基时缺失且 `baseVersion>0` 的待推操作丢弃以防删除复活。
- **未接入任何客户端界面**；桌面 `sync.status` 仍报告不可用（`P10_NOT_WIRED`）；无 TLS/限流/多用户隔离；原生端未消费完整夹具。官方账号的设备进度同步不等于 HongGuo Sync。
- 本地业务资料仍为 `data.json`/`localStorage`；Sync 上线前 P3–P9 只报告不可用，不依赖 P10 完成本地能力验收。
- 新平台升级状态时，证据必须同时填写 OS/架构/设备、应用版本/构建提交、core/sync 协议范围、渠道、日期、逐项结果与限制；有客户端代码才可转“开发中”。
- Windows ARM64、浏览器扩展、独立 CLI、公共云托管当前仅历史可行性候选，不在本轮明确承诺范围；智能手表不开发。HarmonyOS/TV/车载/浏览器与服务端不能因同族共用代码跳过独立验收。
- 协议设计见 [cross-platform-architecture.md 第 4 节](cross-platform-architecture.md)。

## 5. 更新规则

1. **证据先行**：状态升级必须附提交/构建号、设备或环境、检查项、日期与结果；不能用“理论可行”“Electron 支持该平台”“编译通过”升级阶段。
2. **一次只进一级**：除同一条证据同时覆盖多级外，不得跳级；从“未开始”到“开发中”需有实际代码分支/原型记录。
3. **正式发布门槛**：只有“完整验收”通过且正式发行工件/商店页面/镜像可用后才能写“正式支持”；发行回执同时写入本矩阵与 `docs/platform-*.md`。
4. **降级与撤回**：发现关键回归、签名/商店失效、协议不兼容或长期未维护时，必须降级状态并注明原因与替代方案，不得保留过时“正式支持”。
5. **同提交维护**：影响平台状态、能力或限制的提交应同时更新本矩阵；S3 UI 重构与共享核心新增不自动升级平台阶段，只有已登记的构建/安装/自动化验收证据才允许升级，源码存在或静态检查不等于平台支持证据。
