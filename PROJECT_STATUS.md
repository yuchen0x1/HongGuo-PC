# 项目状态（自主维护视图）

更新时间：2026-12-28（北京时间）。

| 项目 | 状态 |
|---|---|
| 当前正式版 | 6.53（`v6.53`，2026-12-26 发布，北京时间 22:00）；冻结源码 `ca3ce26a815f2c8cad8cdd6bb1140b8a84c6b11a`，安装器 SHA-256 `f42d342467d4b92422dfc7b434565ddf4cc5629152dadfa03aef8589f00f7bdd`（157,210,505 字节）；回执见 [release-6.53](docs/release-6.53.md) |
| 当前正式支持平台 | **仅 Windows x64**（Windows 10/11共用NSIS安装EXE + `latest.yml`；EXE未签名）。Win10保持既有支持范围但缺独立实机证据，安装/启动/播放/下载/迁移不能因共用工件写通过；其余平台未发布 |
| 当前源码候选 | 已整合`a865fd8`的S2.1/S2.2；当前准备`6.55.0`，尚未正式发行。`v6.54`冻结后Windows候选失败、未发布，标签不移动；正式仍6.53 |
| 平台路线图 | 已将除智能手表外的以下平台全部纳入长期规划：Windows 10/11、Linux（Ubuntu/Debian/Fedora/Arch 等）、macOS（Intel/Apple Silicon）、Android 手机/平板/折叠屏、iPhone/iPad、HarmonyOS、Android TV/Google TV/Apple TV/Fire TV、Android Automotive OS、Web/PWA、Docker/NAS 私有部署；**智能手表明确不开发** |
| 跨平台阶段 | P0（Windows 稳定与统一核心接口）进行中；P1–P10 均未开始，不得宣称支持。各平台阶段、能力与证据见 [平台支持矩阵](docs/platform-support-matrix.md)、[平台路线图](docs/platform-roadmap.md)、[跨平台架构](docs/cross-platform-architecture.md) |
| S2/S3状态 | S2.1/S2.2已实现12基础组件、独立详情与首页/发现接入，历史验收见升级计划第12/13节；S3全页面重写未开始，现行约束在第14节。core/services/适配器仍是目标，边界守卫已落地并接入`npm test`（扫描77文件、冻结38旧文件、26项规则自测），不能写成业务服务已实现 |
| 本轮验证边界 | 主代理已验证routes12/groups8及LF/CRLF、8836版本比较、安装器配置/更新专项和隔离输出目录生产构建；本机主单元840/840，后续平台检查受safe-delete阻断，**本轮整测未全绿**；npm audit未取得本轮完整结果，不能沿用旧0漏洞作当前结论 |
| 源码回归（6.53） | 本机 `npm test`：807/807 单元测试、124 项平台检查通过；`npm run build:react` 通过；同提交标签 Test `51956400422` 与 Windows 候选 `51956400462` 成功（含安装载荷核对、首启浅色、隔离安装、同版本重装、6.52.0→6.53.0 真实安装器升级）；发布 `51957902059`、README 同步 `51957987960` 成功 |
| 依赖与安全 | axios1.23.0；6.53历史审计0漏洞，本轮npm audit未取得完整结果；主代理查询GitHub三类安全告警0。代理仅HTTP/HTTPS、拒绝SOCKS/FTP；safeStorage拒绝basic_text，不可用仅会话内存并提示 |
| Sync与兼容 | HongGuo Sync未实现；P3–P9预留、P10启用。协议N/N-1明确当前/上一主版本，次版本兼容加法；墓碑180天且活跃游标越过，过期先快照重基；进度reset新代际优先旧sample/completed；安全存储失败停注册上传、拒绝明文回退 |
| 数据与播放边界 | 6.52.0→6.53.0 升级保留设置、观看记录、localStorage 与既有下载；`data.json.bak` 恢复机制保留；仅 ByteVC2 分集仍不支持；播放能力按线路与分集逐集判断 |
| 已知验收边界 | 6.53未在显卡冻结实机复测、未做真机拖动与安装版逐集实播；官方红果账号进度读写是独立来源能力，不计HongGuo Sync。S2源码窗口验收不能替代安装器、应用内更新或Win10实机 |
| 架构与静态门禁 | Electron45.5.0 + React19.3.1 + Vite8.4.0 + Node22.12+；main6588行、preload147方法/114 IPC注册、前端34文件引用桥/128静态具名调用、纯组件模型11个。旧违规SHA-256+列表冻结，仅未改可留；新改零违规，含ui/pages/helpers/core/services与间接依赖；main.jsx仅composition、App无特权。静态门禁不替代规则/Token/a11y专项 |

架构、构建与测试入口详见 [项目审计](PROJECT_AUDIT.md)、[跨平台架构](docs/cross-platform-architecture.md)、[平台路线图](docs/platform-roadmap.md)、[平台支持矩阵](docs/platform-support-matrix.md)、[现代影院升级计划](docs/modern-cinema-upgrade-plan.md)、[维护看板](docs/maintenance.md) 与 [贡献指南](CONTRIBUTING.md)。
