# 项目状态（自主维护视图）

更新时间：2026-12-28（北京时间）。

| 项目 | 状态 |
|---|---|
| 当前正式版 | 6.55（`v6.55`，2026-12-28 21:01 北京时间发布）；冻结源码 `c9872b04b26efd6118d4f3414d54a3a2459f287b`，安装器 `hongguo-downloader-6.55-win-x64-setup.exe` 157,217,080 字节、SHA-256 `a59221d77c6bade6fa949db7b30ef3b1b1e31a3e7d9ca10051988808d4d8fb44`；回执见 [release-6.55](docs/release-6.55.md)。`v6.54` 冻结候选因 CRLF 路由检查失败未发布，标签保留不移动 |
| 当前候选 | **6.56（Wave 1，跨平台实施第一阶段）**：源码版本 `6.56.0`，新增共享核心、服务契约/Electron 适配、HongGuo Sync 参考实现、无头服务端、Web/PWA 原型、原生源码脚手架、Linux/macOS 构建配置；本机 282 项新增自动化通过、平台检查 129→137。**同提交 CI、Windows 候选、发布与应用内更新待完成**；回执见 [release-6.56](docs/release-6.56.md) |
| 当前正式支持平台 | **仅 Windows x64**（Windows 10/11 共用 NSIS 安装 EXE + `latest.yml`；EXE 未签名）。Win10 保持既有支持范围但缺独立实机证据，安装/启动/播放/下载/迁移不能因共用工件写通过；**其他平台均未发布、不构成支持** |
| 平台路线图 | 已将除智能手表外的以下平台全部纳入长期规划：Windows 10/11、Linux（Ubuntu/Debian/Fedora/Arch 等）、macOS（Intel/Apple Silicon）、Android 手机/平板/折叠屏、iPhone/iPad、HarmonyOS、Android TV/Google TV/Apple TV/Fire TV、Android Automotive OS、Web/PWA、Docker/NAS 私有部署；**智能手表明确不开发** |
| 跨平台阶段 | P0 进行中；6.56 Wave 1 后支持矩阵（[platform-support-matrix.md](docs/platform-support-matrix.md)）：Ubuntu、macOS、Android 系、iOS/iPadOS、HarmonyOS NEXT、TV 系、AAOS、Web/PWA、Docker/NAS、HongGuo Sync 为**开发中**（依据仅为源码/配置/自动化测试/本机冒烟）；Debian/Fedora/Arch、HarmonyOS Android 兼容版本、NAS 实机等仍未开始；所有非 Windows 平台均无安装包、未实机验证、未正式发布。路线图见 [platform-roadmap.md](docs/platform-roadmap.md) |
| S2/S3状态 | S2.1/S2.2 已实现 12 基础组件、独立详情与首页/发现接入，历史验收见升级计划第 12/13 节；S3 全页面重写未开始，现行约束在第 14 节。6.56 已建立 `src/core`、`src/services`、`src/platform/{contracts,electron}` 与共享核心/服务检查，但**尚未接入现有桌面界面**；边界守卫扫描 97 文件、冻结 38 旧文件、0 新增/改动违规、26 项规则自测，不能写成桌面业务已迁移 |
| 6.55 源码回归 | 同提交标签 Test `52298406495` 与 Windows 候选 `52298406462` 成功：840/840 单元测试、129 项平台检查、安装载荷 4 文件逐字节、首启浅色、隔离安装、同版本重装、6.53.0→6.55.0 真实安装器升级；发布 `52300241990`、README 同步 `52300373934`（提交 `9020c8e`）、6.53→6.55 真实应用内更新 `52300421252` 成功 |
| 6.56 本机验证 | 既有 840 单元测试列表未改动；平台检查 129→137；新增自动化 282 项通过（共享核心 84、同步核心 43、服务契约 40、服务端 28、Web 单元 70、同步 e2e 17）；Web 49 项构建/PWA/静态检查通过（Vite 产物 `dist-web`）；服务端真实 HTTP 冒烟 `/api/health`、静态托管、同步注册/推送/拉取与鉴权、路径穿越防护通过；上游搜索本机 HTTP 444。**本机无 Docker/Gradle/Xcode/DevEco/Xcode CLI，未构建 Linux/macOS 包，未编译/运行原生工程，未在真实浏览器或真实媒体验证** |
| 本机验证边界 | 本机隔离输出目录生产构建通过；既有 6.55 专项 routes12/groups8 含 LF/CRLF、8836 版本比较、安装器配置、更新契约通过；6.56 `check-release-version` 9,025 对版本通过、`check-windows-installer --config` 通过、`release-notes` 51 历史版本通过、`check-workflow-governance` 8/8 通过；**整轮以 CI 为准**；npm audit 本轮无完整结果，GitHub 安全告警查询见回执记录 |
| 依赖与安全 | axios 1.23.0；6.53 历史审计 0 漏洞，本轮 npm audit 未取得完整结果（网络不可用），未安装任何新依赖；代理仅 HTTP/HTTPS、拒绝 SOCKS/FTP；safeStorage 拒绝 basic_text，不可用仅会话内存并提示；Sync 令牌仅存 SHA-256 哈希、setupKey 恒定时间比较、Web CSP 同源、服务端静态托管防穿越/点文件/symlink 逃逸 |
| Sync与兼容 | 6.56 新增 HongGuo Sync JS 参考实现（协议/冲突/客户端引擎/单命名空间单用户服务端，60 项测试含 17 项真实 HTTP e2e），**未接入任何客户端界面**，无 TLS/限流/多用户，原生端未消费完整夹具，不宣称可用；官方账号进度不等于 Sync。协议以 `src/core/version.mjs` 的 core/sync `1.0` 为准；墓碑 180 天且全部未撤销设备游标越过才回收；409 `CURSOR_EXPIRED` 后快照重基，缺失且 `baseVersion>0` 的待推操作丢弃；进度 reset 新代际优先旧 sample/completed；安全存储失败停注册上传、拒绝明文回退 |
| 数据与播放边界 | 6.53.0→6.55.0 真实安装器升级与应用内更新保留隔离资料已验证；6.56 桌面运行时逻辑与数据格式未改，升级基线 `previousRelease` 已改 6.55.0；`data.json.bak` 恢复机制保留；仅 ByteVC2 分集仍不支持；播放能力按线路与分集逐集判断；Web 未用真实可解码媒体验证播放/续播 |
| 已知验收边界 | 6.55/6.56 未新做整集播完/自动连播、声音输出、真机人工拖动、安装版逐集实播或 Windows 10 独立实机验收；S2.2 源码窗口/片段检查不替代安装版结论；Linux 无构建记录、Docker 未构建镜像、Linux/macOS/原生/Web/PWA 未实机、原生工程未编译、macOS 未签名公证、Docker/NAS 未部署；官方红果账号进度读写是独立来源能力，不计 HongGuo Sync |
| 架构与静态门禁 | Electron 45.5.0 + React 19.3.1 + Vite 8.4.0 + Node 22.12+；main 6588 行、preload 147 方法/114 IPC 注册、前端 34 文件引用桥/128 静态具名调用、纯组件模型 11 个。旧违规 SHA-256+列表冻结，仅未改可留；新改零违规，含 ui/pages/helpers/core/services 与间接依赖/类型导入；main.jsx 仅 composition、App 无特权。共享核心纯 ESM 不依赖 Node/浏览器全局；`window.electronAPI` 仅存在于 Electron 适配层；静态门禁不替代规则/Token/a11y 专项 |
| 下一轮注意 | 若 6.56 发布成功，下一轮 bump 到 `6.57.0` 时把 `previousRelease` 从 6.55.0 改为 6.56.0 及最终公开安装器 SHA-256（发布后回填 [release-6.56](docs/release-6.56.md)）；历史分支 `private/6.38-core` 已完整归档到 `backups/private-6.38-core-20261228.bundle` 并移除，本地与远端仅 `main`；未跟踪 `repo/` 为用户本地嵌套副本，勿提交或删除 |

架构、构建与测试入口详见 [项目审计](PROJECT_AUDIT.md)、[跨平台架构](docs/cross-platform-architecture.md)、[平台路线图](docs/platform-roadmap.md)、[平台支持矩阵](docs/platform-support-matrix.md)、[现代影院升级计划](docs/modern-cinema-upgrade-plan.md)、[维护看板](docs/maintenance.md) 与 [贡献指南](CONTRIBUTING.md)。
