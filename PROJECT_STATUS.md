# 项目状态（自主维护视图）

更新时间：2026-12-28（北京时间）。

| 项目 | 状态 |
|---|---|
| 当前正式版 | 6.55（`v6.55`，2026-12-28 21:01 北京时间发布）；冻结源码 `c9872b04b26efd6118d4f3414d54a3a2459f287b`，安装器 `hongguo-downloader-6.55-win-x64-setup.exe` 157,217,080 字节、SHA-256 `a59221d77c6bade6fa949db7b30ef3b1b1e31a3e7d9ca10051988808d4d8fb44`；回执见 [release-6.55](docs/release-6.55.md)。`v6.54` 冻结候选因 CRLF 路由检查失败未发布，标签保留不移动 |
| 当前正式支持平台 | **仅 Windows x64**（Windows 10/11共用NSIS安装EXE + `latest.yml`；EXE未签名）。Win10保持既有支持范围但缺独立实机证据，安装/启动/播放/下载/迁移不能因共用工件写通过；其余平台未发布 |
| 平台路线图 | 已将除智能手表外的以下平台全部纳入长期规划：Windows 10/11、Linux（Ubuntu/Debian/Fedora/Arch 等）、macOS（Intel/Apple Silicon）、Android 手机/平板/折叠屏、iPhone/iPad、HarmonyOS、Android TV/Google TV/Apple TV/Fire TV、Android Automotive OS、Web/PWA、Docker/NAS 私有部署；**智能手表明确不开发** |
| 跨平台阶段 | P0（Windows 稳定与统一核心接口）进行中；P1–P10 均未开始，不得宣称支持。各平台阶段、能力与证据见 [平台支持矩阵](docs/platform-support-matrix.md)、[平台路线图](docs/platform-roadmap.md)、[跨平台架构](docs/cross-platform-architecture.md) |
| S2/S3状态 | S2.1/S2.2已实现12基础组件、独立详情与首页/发现接入，历史验收见升级计划第12/13节；S3全页面重写未开始，现行约束在第14节。core/services/适配器仍是目标，边界守卫已落地并接入`npm test`（扫描77文件、冻结38旧文件、26项规则自测），不能写成业务服务已实现 |
| 6.55 源码回归 | 同提交标签 Test `52298406495` 与 Windows 候选 `52298406462` 成功：840/840 单元测试、129 项平台检查、安装载荷4文件逐字节、首启浅色、隔离安装、同版本重装、6.53.0→6.55.0 真实安装器升级；发布 `52300241990`、README 同步 `52300373934`（提交 `9020c8e`）、6.53→6.55 真实应用内更新 `52300421252` 成功 |
| 本机验证边界 | 本机隔离输出目录生产构建通过；专项 routes12/groups8含LF/CRLF、8836版本比较、安装器配置、更新契约通过；主单元840/840通过，但整测后续5项触发 safe-delete 批量清理拦截，**整轮以 CI 为准**；npm audit 本轮无完整结果，GitHub 三类开放安全告警为0 |
| 依赖与安全 | axios1.23.0；6.53历史审计0漏洞，本轮npm audit未取得完整结果；主代理查询GitHub三类安全告警0。代理仅HTTP/HTTPS、拒绝SOCKS/FTP；safeStorage拒绝basic_text，不可用仅会话内存并提示 |
| Sync与兼容 | HongGuo Sync未实现；P3–P9预留、P10启用。协议N/N-1明确当前/上一主版本，次版本兼容加法；墓碑180天且活跃游标越过，过期先快照重基；进度reset新代际优先旧sample/completed；安全存储失败停注册上传、拒绝明文回退 |
| 数据与播放边界 | 6.53.0→6.55.0 真实安装器升级与应用内更新保留隔离资料已验证；`data.json.bak` 恢复机制保留；仅 ByteVC2 分集仍不支持；播放能力按线路与分集逐集判断 |
| 已知验收边界 | 6.55 未新做整集播完/自动连播、声音输出、真机人工拖动、安装版逐集实播或 Windows 10 独立实机验收；S2.2 源码窗口/片段检查不替代安装版结论；官方红果账号进度读写是独立来源能力，不计HongGuo Sync |
| 架构与静态门禁 | Electron45.5.0 + React19.3.1 + Vite8.4.0 + Node22.12+；main6588行、preload147方法/114 IPC注册、前端34文件引用桥/128静态具名调用、纯组件模型11个。旧违规SHA-256+列表冻结，仅未改可留；新改零违规，含ui/pages/helpers/core/services与间接依赖/类型导入；main.jsx仅composition、App无特权。静态门禁不替代规则/Token/a11y专项 |
| 下一轮注意 | bump 到 `6.56.0` 时把 `previousRelease` 从 6.53.0 改为 6.55.0 及上述 SHA-256；历史分支 `private/6.38-core` 已完整归档到 `backups/private-6.38-core-20261228.bundle` 并移除，本地与远端仅 `main` |

架构、构建与测试入口详见 [项目审计](PROJECT_AUDIT.md)、[跨平台架构](docs/cross-platform-architecture.md)、[平台路线图](docs/platform-roadmap.md)、[平台支持矩阵](docs/platform-support-matrix.md)、[现代影院升级计划](docs/modern-cinema-upgrade-plan.md)、[维护看板](docs/maintenance.md) 与 [贡献指南](CONTRIBUTING.md)。
