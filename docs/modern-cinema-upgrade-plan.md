# 红果短剧 Modern Cinema 升级计划与 S3 跨平台约束

> 现行索引（2026-12-30）：正式版为 6.57（`v6.57`，冻结源码 `79bd329e`，Windows x64，6.56→6.57 应用内更新已验证；6.57 修复重复 `overrides` 键丢失依赖安全锁定并更新锁文件、修复 Android 播放页分集信息竞态，桌面运行时逻辑未改，回执见 [release-6.57.md](release-6.57.md)）；6.55 与 S2.1/S2.2 历史验收原文保留在第 12/13 节。`v6.54` 已冻结但 Windows 候选失败、未发布，标签不移动。源码审计快照为 `a865fd8`。**Wave 1 跨平台真实工件以预发布 `v6.56-beta.2` 提供**（回执见 [release-6.56.md](release-6.56.md)）：已新增共享核心、服务契约与 Electron 适配、Sync 参考实现、无头服务端、Web/PWA 原型与原生源码脚手架，**均未接入现有桌面界面**，S3 全页面重写仍未开始（第 14 节规划与硬门槛继续有效，实施记录见第 15 节）。第 0/1/4/8–11 节保留阶段一历史记录，不代表当前未完成项或最新实测。架构/Sync/平台选择分别以 [跨平台架构](cross-platform-architecture.md)、[路线图](platform-roadmap.md)、[支持矩阵](platform-support-matrix.md) 为单一规范。

## 阶段一原始记录（历史，2026-12-27）

- 编制日期：2026-12-27
- 基线提交：`42c5fbc`（`main`，与 `origin/main` 一致）
- 基线发行：`v6.53`（内部 `6.53.0`，冻结源码 `ca3ce26`，安装器 SHA-256 `f42d3424…bdd`）
- 工作副本：仓库根目录（浅克隆，含全部标签与 `docs/`）
- 本阶段边界：只读审计 + 本地回归基线 + 规划。**未修改任何业务代码、样式、数据结构或发行配置。**

---

## 0. 阶段一已核实的基线

| 项目 | 实测结果 |
|---|---|
| 依赖安装 | `npm ci` 成功（287 个包，Node v22.23.4 / npm 10.9.9） |
| 单元测试 | 807 项全部通过（`node --test`） |
| 平台与集成检查 | 124 项全部通过（`scripts/check-*.cjs`，另含 UI 状态、安装器配置、工作流治理） |
| 渲染层构建 | `npm run build:react` 通过（Vite 8 / rolldown，264ms） |
| 工作树 | `git status` 干净 |
| 说明 | 本机未安装 Electron 图形会话内的逐集实播、Node 侧未接真实 FFmpeg 二进制；真机/在线验收按第 9 节分层另行登记 |

> 结论：6.53 的离线回归基线在本机可复现且全绿，可作为后续所有改造的对照基线。

---

## 1. 现状审计

### 1.1 代码规模与结构

| 层 | 位置 | 规模 | 说明 |
|---|---|---|---|
| 主进程入口 | `main.js` | 6,588 行 | 窗口、协议、取源、下载队列、合并、NAS、更新、代理等仍高度集中 |
| 预加载桥 | `preload.js` | 302 行 | 暴露约 150 个 API，是渲染层唯一出口 |
| 主进程业务模块 | `src/native/*.js` | 22,284 行（约 70 个非测试文件） | 取源、签名、账号、更新、媒体、NAS、合并、弹幕、诊断等已有拆分 |
| 持久化 | `src/store.js` | 509 行 | 单 JSON（`settings` / `playback` / `tasks` / `series` / `mergeTasks`），原子写 + `.bak` 镜像 + 失败保护 |
| 渲染层页面与组件 | `src/components/*.jsx` | 12,510 行（约 40 个组件） | `Player.jsx` 2,967 行、`DownloadManager.jsx` 1,257 行、`Browse.jsx` 848 行、`Settings.jsx` 828 行 |
| 全局样式 | `src/index.css` + 组件 CSS | 1,738 行 + 30 余个 CSS 文件 | 已有 token 变量体系，但存在 Cyber HUD 叠加层与多主题分支 |
| 检查脚本 | `scripts/check-*.cjs` | 132 个 | 覆盖播放、下载、取源、NAS、合并、更新、代理、安全与 UI 契约 |
| 发行与文档 | `docs/` | 150 份 | 每版发行回执、审计、平台评估、更新说明 |

### 1.2 接口边界（改造中不得破坏）

- **IPC 通道**：`ipcMain.handle/on` 约 100 个，覆盖 `get-settings/save-settings`、`play-series`、`download-single-episode`、`hongguo-download-batch`、`merge-series`、`download-series-to-nas`、`check-app-update`、`install-app-update`、`get-watch-history`、`get-series-list`、`get-custom-sources` 等。
- **Preload API**：约 150 个方法（含事件订阅 `onDownloadProgress`、`onAppUpdateState`、`onWatchHistoryUpdated` 等）。
- **安全边界**：渲染器 IPC 校验发送方与帧、生产 CSP 禁内联与 eval、外链主机白名单（GitHub / QQ 群）、更新源固定为本仓库、媒体地址与代理密码不进入渲染层与诊断报告。
- **数据边界**：`data.json` 现有顶层键与字段语义；便携版资料迁移逻辑；账号/设备独立加密文件；代理密码 `safeStorage` 密文。

### 1.3 已有优势

1. 取源链路有明确的降级阶梯与画像/签名版本管理（App 线路、`video_tab`、官网公开线路、字节 VC2 明确拒绝）。
2. 下载队列持久化、暂停/恢复/取消、自动重试与手动重试分离、目录身份与冲突校验均已实现并有脚本守护。
3. 数据层写入原子化，已有 `.bak` 镜像与损坏恢复入口，具备做 schema 迁移的前提。
4. 安全与发布治理成熟：工作流权限最小化、动作固定 SHA、发行资产强校验、每版回执区分验证层级。
5. 测试密度高：807 个单测 + 124 项集成/平台检查，改造成本可被回归网兜住。

### 1.4 主要债务

| 编号 | 问题 | 影响 |
|---|---|---|
| D-1 | `main.js` 6,588 行同时承担窗口、业务、存储、更新 | 拆分风险高，新平台无法复用业务规则 |
| D-2 | 页面路由硬编码在 `App.jsx` 的 `switch` + 全局 `MENU` 数组 | 新增页面需改三处，无法承载任务书的 9 大页面域 |
| D-3 | 组件样式分散在 30 余个 CSS 文件，`index.css` 有 Cyber HUD 覆盖层 | 视觉不统一的风险来源，重构必须收敛 token |
| D-4 | 无 schema 版本字段与迁移框架 | 任务书要求"禁止在没有迁移方案的情况下修改持久化结构" |
| D-5 | 无设备身份、无数据版本号、无冲突解决 | 多端同步无基础 |
| D-6 | 平台适配层缺失，`process.platform` 判断散落主进程与渲染层 | 无法支撑多平台共享业务规则 |
| D-7 | 状态文档漂移：`PROJECT_STATUS.md` 仍写 6.32、`DESIGN.md` 写 6.7、`PRODUCT.md` 写 6.9 | 审计口径不一致，需在阶段二统一 |

### 1.5 现有页面 → 任务书 22 模块映射

| 任务书模块 | 现有落点 | 现状判定 |
|---|---|---|
| 首页内容中心 | `Home.jsx` | 存在，需扩展"精选/继续观看/热门/最近更新"结构 |
| 短剧发现 | `Browse.jsx` | 存在（分类/题材/换一批），需并入选集筛选与统一海报网格 |
| 分类浏览 | `Browse.jsx` 内 | 部分，需独立路由与记忆 |
| 热门排行榜 | `DramaFeed.jsx` | 部分，四榜已有，需统一为排行榜模块 |
| 全局搜索 | `CommandPalette.jsx` + `SearchPanel.jsx` | 存在（Ctrl+K），需并入搜索页 |
| 多来源搜索 | `HongguoDownload.jsx`、`media-sources` | 存在，需整合结果去重展示 |
| 独立剧集详情 | `HongguoDownload.jsx` 内嵌 | **缺独立详情页**（背景主视觉/海报/简介/选集/相关推荐） |
| 专业播放器 | `Player.jsx` | 存在且成熟，仅做外壳与工具栏统一，**不动内核** |
| 我的剧库 | `Player.jsx` + `localLibrary.js` | 存在，需整合收藏/追剧/观看记录/本地视频四栏 |
| 收藏中心 | `SeasonSwitcher`/日历部分 | 部分，需独立数据视图 |
| 追剧清单 | `ReleaseCalendar.jsx` | 部分，追剧数据模型缺失 |
| 观看历史 | `WatchHistory.jsx` + `watch-history.js` | 存在，需并入剧库页签 |
| 更新日历 | `ReleaseCalendar.jsx` | 存在，需改为"追剧更新日历" |
| 下载任务中心 | `DownloadManager.jsx` | 存在，成熟 |
| 合并导出 | `merge-*` + UI | 存在，保留 |
| NAS 管理 | `NasDownload.jsx` + `nas-export.js` | 存在，保留 |
| 视频增强 | `VideoEnhancement.jsx` + `videoEnhancement.js` | 存在，保留 |
| 弹幕和投屏 | `CommentDanmaku` / `OfficialDanmaku` / `CastPanel` | 存在，需在播放器工具栏统一入口 |
| 账号管理 | `AccountManagement.jsx` | 存在，保留 |
| 数据备份和恢复 | `store.js` `.bak` 机制 + 设置入口 | 存在，需升级为可视化备份/恢复中心 |
| 软件更新 | `AppUpdateNotice.jsx` + `app-update*.js` | 存在，保留 |
| 完整设置中心 | `Settings.jsx` | 存在（分类锚点+搜索），需统一分类并接入新模块 |

---

## 2. 现行目标架构索引（取代阶段一蓝本）

目标边界以 [cross-platform-architecture.md 第 2/3/8 节](cross-platform-architecture.md) 与本文第 14 节为准：`src/core` 纯规则、`src/services` 契约/Hook、`src/platform/electron` 桥适配，均为按需增量建设目标，当前尚无这些目标分层。`src/ui`、独立详情与路由表已由 S2 实现，不重复宣称不存在。

页面/组件（含 `App.jsx`）不得直接访问 Electron/Node；只有 `src/main.jsx` 可 composition 导入具体适配器并注入，入口本身无桥/Node 豁免。旧主进程/`preload.js`/IPC 返回值保持原样，由 Electron 适配器包装，**S3 不新增通道命名规范或在 preload 中重写旧协议**。

唯一成功信封：`{ ok: true, data }`；唯一失败信封：`{ ok: false, error: { code, message, retryable, details?, source? } }`。取消同属失败信封，`code: 'CANCELLED'`、用户安全文案与 `retryable: false` 必填；不透传内部异常。旧 `{success}`/裸值/异常在适配器映射，订阅返回退订函数，已执行主进程副作用不承诺可撤销。

---

## 3. 数据兼容与迁移边界（现行）

S3 不改变 `data.json`、下载任务、账号密文、更新清单的字段与语义，不直接给旧文件写入 schema/Sync 元数据。目标模型的版本字段、缺省值、映射与序列化夹具先定义；实际 schema 迁移、旁挂同步文件及双读双写需另设批准门，不能把本节当作已获准迁移。

迁移必须单向/幂等、原子提交，保留原文件、有效 `.bak` 与迁移前快照；失败暂停保存并可回退，不覆盖唯一资料。产品版本、存储 schema、核心协议、Sync 协议分别管理；新格式旧客户端不能安全写入时阻止降级写入，不把未知字段丢掉。完整规则见架构第 4.4 节。

---

## 4. Modern Cinema 设计系统

### 4.1 Token（在现有 `index.css` 变量上收敛，不改类名）

| 类别 | Token | 值 |
|---|---|---|
| 表面 | `--mc-canvas` | `#faf9f7`（暖灰背景） |
| 表面 | `--mc-surface` | `#ffffff`（内容区） |
| 表面 | `--mc-sidebar` | `#f0eeeb` |
| 文字 | `--mc-text` / `--mc-text-2` / `--mc-muted` | `#252523` / `#686661` / `#77736c` |
| 品牌 | `--mc-accent` / `--mc-accent-hover` / `--mc-accent-soft` | `#c8383d` / `#ae2b31` / `#fae9e7` |
| 状态 | `--mc-success` / `--mc-danger` / `--mc-border` | `#33745c` / `#ba3438` / `#e4e1dc` |
| 间距 | `--mc-space-1…8` | 4/8/12/16/20/24/32/40px（8px 基准体系） |
| 圆角 | `--mc-radius-sm/md/lg/sheet` | 8/10/12/16px（海报 12px） |
| 动效 | `--mc-dur-fast/base` / `--mc-ease` | 150ms / 220ms，`cubic-bezier(.2,.7,.3,1)` |
| 字体 | `--mc-font-ui` | 系统 UI + PingFang SC / Microsoft YaHei 回退 |
| 字阶 | 28/20/15/13/12/11 px | 标题/区块/正文/说明/标签/注释 |

- 浅色为默认；深色主题仅替换语义变量值，页面不写条件分支。
- 继续遵守两条例外规则：`.input-field` 只写 `background-color`；玻璃声明只写字面量且由 `build.cssTarget` 保证。
- 动效只用 `transform` / `opacity`，`prefers-reduced-motion` 全部关闭。

### 4.2 组件清单（`src/ui/`，全站唯一实现）

`AppShell` `Sidebar` `TopBar` `PageHeader` `SectionHeader` `PosterCard`(3:4) `PosterGrid` `PosterRow` `ContinueCard` `RankItem` `EpisodeChip` `EpisodeGrid` `Tabs` `SegmentedControl` `Chip` `Button` `IconButton` `Input` `Select` `Toggle` `ProgressBar` `Modal` `Sheet` `Drawer` `DropdownMenu` `EmptyState` `ErrorState` `Skeleton` `Toast` `Badge` `SearchField` `Kbd`

规则：任何页面不得自行拼装已有组件的变体；新增需求先扩展组件。

### 4.3 九大页面域重构顺序

1. **首页**：精选（真实剧集数据）→ 继续观看（观看记录）→ 热门推荐（四榜）→ 最近更新（上新日历）
2. **发现**：分类/题材/筛选器 + 3:4 海报网格（保留换批与分页记忆）
3. **搜索**：全局搜索 + 多来源结果 + 搜索历史 + 链接解析（已有功能迁移入口）
4. **详情**（新建）：背景主视觉 + 海报 + 简介 + 选集 + 相关推荐（复用现有分集数据接口）
5. **播放器**：外层工具栏与沉浸式区域，**不改 `Player.jsx` 播放内核**，仅收敛外观与入口
6. **剧库**：收藏 / 追剧 / 观看记录 / 本地视频 四个页签
7. **下载中心**：进度、速度、队列、失败重试、NAS 入口
8. **追剧中心**：追剧清单 + 更新提醒 + 更新日历
9. **设置中心**：分类锚点 + 搜索 + 保存状态（沿用现有行为）

---

## 5. HongGuo Sync 规范索引（v1 参考实现已落地，未接入客户端）

唯一规范为 [cross-platform-architecture.md 第 4 节](cross-platform-architecture.md)：稳定实体键/操作幂等键、基线与服务端游标、墓碑双条件回收及过期快照重基、进度 reset 代际优先顺序、账户队列隔离、安全存储失败降级、N/N-1 主版本兼容。不同步媒体本体/路径/签名地址，不用官方 Cookie 当 Sync 凭据。6.56 已新增 `src/core/sync`、`server/sync` 与 `conformance/sync` JS 参考实现（60 项测试通过），但未接入任何客户端界面、无 TLS/限流/多用户，尚不可用。

P3–P9 先完成本地能力和 Sync 契约预留，P10 再启用服务与引擎并逐端补验收；本节不再维护第二套 `rev/Lamport` 或明文设备 ID 文件规则。

---

## 6. 多平台规范索引（取代阶段一简表）

平台范围、P0–P10 顺序及退出条件以 [platform-roadmap.md](platform-roadmap.md) 为准；真实支持状态以 [platform-support-matrix.md](platform-support-matrix.md) 为准；技术候选/适配端口/6.56 实现快照/官方依据见 [cross-platform-architecture.md 第 5/6/10/11 节](cross-platform-architecture.md)。Windows 保留 Electron + React，其余平台不强制统一语言/UI。

覆盖 Windows 10/11、Linux Ubuntu/Debian/Fedora/Arch 等、macOS Intel/Apple Silicon、Android 手机/平板/折叠屏、iPhone/iPad、HarmonyOS 按版本、Android TV/Google TV/Fire TV/Apple TV、Android Automotive、Web/PWA、Docker/NAS；智能手表不开发。TV 有独立 10 英尺首页与焦点系统；车载按 OEM/类别/审核评估驻车视频并严格执行 UX 限制；Web 保留浏览/按能力播放/未来同步，不能缩成“仅资料管理”；移动/服务端有各自安全存储与生命周期。框架原型通过前均为候选，不把框架支持冒充本产品支持。

---

## 7. 分阶段执行与门禁

| 阶段 | 交付物 | 退出门禁 | 状态 |
|---|---|---|---|
| S1 审计与计划 | 本文档 + 可复现基线 | 807 单测 + 124 平台检查 + 构建通过 | **已完成** |
| S2 回归基线与设计系统 | S2.1：token 语义层 + 12 个基础组件 + 路由表 + 独立详情页；S2.2：首页、发现和详情接入与真实窗口验收 | 旧页面回归全绿 + 浅/深两套主题验证 | S2.2 已完成；其他页面接入归后续S3，详见第13节 |
| S3 逐页面重构 | 既有九大页面域增量改造（详情已存在）+ 服务/纯模型按需包装，详见第14节 | 新改文件零平台违规；每页对应测试/真实交互验收 | 全页面重构未开始；静态边界门禁已接入`npm test`；6.56 已建立共享核心与服务层候选实现但未接入旧页面（第15节） |
| S4 业务架构深拆（历史编号） | 原蓝本后续深拆，不阻碍 S3 先按服务边界包装现有 IPC；不一次性搬迁主进程 | 另立范围与兼容迁移批准门，不能用 S4 未开始豁免 S3 | 未开始 |
| S5 多平台客户端（历史编号） | 执行 P1–P9，不跳过 Linux/macOS/TV/鸿蒙/车载 | 每平台按支持矩阵逐级证据，不以 Sync 尚未完成阻塞本地首版 | 6.56 Wave 1 进入“开发中”：Web/PWA 原型、无头服务端与 Docker 模板、原生源码脚手架、Linux/macOS 构建配置；未构建/未编译/未实机/未发布 |
| S6 多端同步（历史编号） | 对应 P10；以架构第4节为唯一规范 | 冲突/离线/安全/兼容及逐端同步验收 | 6.56 交付 JS 参考实现与测试（60 项），未接入客户端、无 TLS/限流/多用户，仍为开发中 |
| S7 构建与真实验收（历史编号） | 每阶段均执行本阶段门禁，不推迟到最后才验收 | 候选/安装/实播按层级分别登记 | 持续；不能覆盖第12/13节的已完成证据 |

---

## 8. 回归基线矩阵（21 项必保能力）

| 能力 | 现有自动化覆盖 | 验证层级 | 当前状态 |
|---|---|---|---|
| 首集播放 | `check-app-source-v5.cjs`、`check-app-source.cjs`、`check-official-web-playback` 相关、`check-app-media.cjs` | 模拟 + CI | 通过 |
| 后续集播放 | `check-source-recovery.cjs`、`check-source-retry.cjs`、`check-player-navigation-refresh.cjs` | 模拟 + CI | 通过 |
| 连续播放 | `check-next-cache.cjs`、`check-player-prefetch-ahead.cjs`、`check-player-online-quality.cjs` | 模拟 + CI | 通过 |
| 切集 | `check-player-navigation.cjs`、`check-player-prefetch.cjs`、组件测试 `player-frame-lifecycle` | 模拟 + CI | 通过 |
| 断点续播 | `check-player-resume.cjs`、`check-player-recovery.cjs`、`check-watch-history*.cjs` | 模拟 + CI | 通过 |
| 倍速 | `check-playback-speed.cjs`、`check-player-shortcuts.cjs` | 模拟 + CI | 通过 |
| 全屏 | `check-picture-in-picture-mode.cjs`、`check-danmaku-fullscreen.cjs`、`check-window-layout.cjs` | 模拟 + CI + 真机 | 模拟通过，真机待登记 |
| 画中画 | `check-picture-mode.cjs`、`check-settings-picture-in-picture.cjs`、`check-floating-player-*.cjs` | 模拟 + CI | 通过 |
| 视频增强 | `src/components/VideoEnhancement.jsx` + 单测/`check-player-controls.cjs` | 模拟 + 单元 | 通过 |
| 弹幕 | `check-danmaku-official-ui.cjs`、`check-danmaku-live.cjs`、`comment-danmaku.test.mjs` | 模拟 + 在线 | 模拟通过，在线待登记 |
| 下载 | `check-download-*.cjs`、`check-download-manager.cjs`、`check-hls-*.cjs`、`check-decrypt-worker.cjs` | 模拟 + CI | 通过 |
| 暂停恢复 | `check-playback-alerting.cjs`、`check-playback-speed.cjs`、`check-record-controls.cjs` | 模拟 + CI | 通过 |
| 自动重试 | `check-source-retry.cjs`、`check-media-recovery.cjs`、`check-download-quality-integration.cjs` | 模拟 + CI | 通过 |
| 合并导出 | `check-merge.cjs`、`check-merge-optimization.cjs`、`check-merge-benchmark.cjs` | 模拟 / 可选 | 通过 |
| NAS | `check-nas-export.cjs`、`check-nas-download-ui.cjs`、`check-share-security.cjs` | 模拟 + CI | 通过 |
| 数据备份恢复 | `check-store.cjs`、`check-issue43-storage.cjs`、`check-portable-data.cjs` | 模拟 + CI | 通过 |
| 账号 | `check-hongguo-identity.cjs`、`check-account-*.test.cjs`、`verify-account-*.cjs` | 模拟 + 真机 | 模拟通过，真机待登记 |
| 应用更新 | `check-app-update*.cjs`、`check-release-*.cjs`、`verify-windows-live-update.cjs` | CI + 真实安装 | CI 通过，真实升级待登记 |
| 代理 | `check-proxy-routing.cjs`、`check-app-update-proxy.cjs` | 真实回环 | 通过 |
| 安全边界 | `check-renderer-security.cjs`、`check-web-media-guard.cjs`、`check-deletion-boundary.cjs` | 模拟 + CI | 通过 |
| 工作流治理 | `check-workflow-governance.cjs`、`check-repository-hygiene.cjs` | CI | 通过 |

> 说明：上表"通过"指本机离线可复现的自动化；真实在线播放、安装版逐集实播、真机外设需在阶段七单独执行并记录，不计入本阶段结论。

---

## 9. 版本与发行

- 当前正式版 `6.57.0`（2026-12-30 发布，冻结源码 `79bd329e`）；`previousRelease` 为真实上一正式版 `6.56.0`（SHA-256 `e0fd9119b1b3f23cc70696a40c93b96c42c3d1aa830f204d18f65095c753e1c6`），下轮 bump 到 `6.58.0` 时须改为 `6.57.0`（SHA-256 `17366fa7e662744abf5d073ded5d6d637929f64470953fc1e9ca7638b30b8cd1`）；发布与验收见 [release-6.57.md](release-6.57.md)。
- 发行资产仍保持 Windows x64 安装 EXE 与 `latest.yml` 一一对应；历史资产不删除、不覆盖。
- 每个平台单独登记发行状态；已上线平台需跟进 Windows 电脑版版本号。
- 统一版本号、能力位、数据协议版本三者对齐。

---

## 10. 已知风险

| 风险 | 缓解 |
|---|---|
| 上游播放画像/签名再次变更 | 沿用单变量报文对照流程，不改常量猜签名 |
| 主进程拆分引入行为漂移 | 服务先做 façade 委托，原有 IPC 与测试不动；逐文件迁移，每步跑全量 |
| UI 重构破坏已有交互契约 | 先建 `src/ui` 组件并出状态检查，再逐页替换；旧类名与 data 属性保留 |
| 数据迁移损坏 | 迁移前双备份 + 原子替换 + 失败停机提示 |
| 多平台范围过大 | 先落桌面与设计系统，新平台按能力矩阵分批，单独立项验收 |
| 本机沙箱限制（批量删除阈值）影响部分测试 | 已在 `AGENTS.md` 记录，以 CI 与干净环境为准 |

---

## 11. 下一步（S2 首批任务）

1. 收敛 token 到 `src/index.css`，为旧变量建立别名映射，确保 132 项检查中与颜色/主题相关的断言不失败。
2. 新建 `src/ui/` 基础组件（第一批 12 个），每个配状态检查。
3. 新建独立剧集详情页路由（`series/:id`），数据走现有 `get-public-details` / `get-series-episodes`，不做假数据。
4. 把 `App.jsx` 的 `switch` 路由抽为路由表，保持所有旧页面 ID 与导航行为。
5. 每步完成后跑 `npm test` 与 `npm run build:react`，结果附在提交说明中。


---

## 12. S2.1 实施记录（2026-12-27 完成）

### 12.1 实际完成项

| 子项 | 结果 |
|---|---|
| Modern Cinema Token | `src/index.css` 浅色调色板切换为暖灰 `#faf9f7` / 白 `#ffffff` / 深炭 `#252523` / 珊瑚红 `#c8383d` 等规定色值；保留全部 129 个旧变量名、深色主题 82 个覆盖值原样不动 |
| 语义 token 层 | 新增 `src/ui/tokens.css`：`--mc-*` 只作为旧变量的别名，不重复写字面量、不修改旧变量含义，浅/深色自动跟随 |
| 基础组件库 | `src/ui/` 交付 12 个组件：Button、IconButton、Chip、SegmentedControl、SearchField、PageHeader、SectionHeader、PosterCard、Badge、ProgressBar、EmptyState、Skeleton；统一 `src/ui/index.js` 出口 |
| 组件样式 | `src/ui/ui.css` 全部使用 `--mc-*`，无颜色字面量，含 `prefers-reduced-motion` 分支 |
| 路由体系 | `App.jsx` 内置统一 `ROUTES` 表与 `GROUPS` 表：页面渲染、侧栏分组、页签、工具栏位置、命令面板菜单均由注册表派生，移除原 `renderPage` 的 `switch` 硬编码；日历点播的回调保持原逻辑不变 |
| 独立剧集详情页 | 新增 `src/components/SeriesDetail.jsx` + `SeriesDetail.css` + 纯数据模型 `seriesDetailModel.mjs`；数据全部来自真实接口 `getSeriesEpisodes` / `getPublicDetails` / `searchResolve` / `playSeries` |
| 详情页入口 | 首页「继续观看」条目下新增「剧集详情」链接，携带真实 `series_id` 跳转；无剧集时展示空状态，不显示假数据 |
| 兼容别名 | 旧变量名、旧 CSS 类名、`data-nav-group` / `data-page-tab` / `data-page` 属性、`MENU` 导出一律保留；`icon: Bookmark` 等既有图标不变 |

### 12.2 修改文件与原因

| 文件 | 变更 | 原因 |
|---|---|---|
| `src/index.css` | 浅色调色板 10 行改为 Modern Cinema 值，焦点/光晕色同步 | 统一浅色视觉基准；深色块未改 |
| `src/ui/tokens.css` | 新增 | `--mc-*` 别名层，兼容旧变量 |
| `src/ui/ui.css` | 新增 | 组件统一样式，仅消费 token |
| `src/ui/*.jsx`、`src/ui/index.js`、`src/ui/a11y.js` | 新增 12 组件 + 键盘/进度纯函数 | 建立全站唯一组件实现 |
| `src/App.jsx` | 路由表内联、移除 switch、新增 detail 路由与 `navigate(page, params)` | 消除新增页面多处硬编码；保持测试桩所需的默认导入方式 |
| `src/components/SeriesDetail.jsx` / `.css` / `seriesDetailModel.mjs` | 新增 | 独立详情页（背景主视觉、3:4 海报、简介、选集、真实状态） |
| `src/components/Home.jsx` / `Home.css` | 继续观看条目增加「剧集详情」入口与对应样式 | 让详情页有真实可达入口 |
| `scripts/check-ui-tokens.cjs` | 新增 | 守卫旧变量不被删除、色板符合规范、`--mc-*` 可解析、`ui.css` 无字面量 |
| `scripts/check-ui-components.cjs` | 新增 | 守卫 12 个组件导出并运行组件单测 |
| `src/ui/__tests__/ui-components.test.mjs` | 新增 | 13 项组件语义/可访问性单测 |
| `scripts/check-routes.cjs` | 新增 | 守卫路由注册表完整性、无 switch、详情入口 |
| `scripts/check-series-detail.cjs` | 新增 | 守卫详情页只调用真实接口、无 mock 数据、样式仅用 token |
| `src/components/__tests__/series-detail-model.test.mjs` | 新增 | 5 项详情数据模型单测 |

### 12.3 本阶段测试结果（本机）

| 测试 | 结果 |
|---|---|
| `npm test` | 通过：**812 项单元测试**、**128 项平台/集成检查**，退出码 0 |
| `npm run build:react` | 通过 |
| `scripts/check-ui-theme-tokens.cjs` | 通过（浅色对比度全部达标，深浅主题状态色契约不变） |
| 组件单测 | 13/13 通过 |
| 详情模型单测 | 5/5 通过 |
| 原有回归 | `check-ui-state.cjs`、`check-calendar-playback.cjs`、`check-player-navigation.cjs`、`check-settings-picture-in-picture.cjs`、`check-player-download-state.cjs` 等全部通过，未修改或跳过任何既有测试 |

### 12.4 未完成项（明确不冒称完成）

1. **Electron 真实窗口/截图验收未做**：`check-ui-theme.cjs`（`--baseline` / `--after`）属于被 `npm test` 跳过的真窗口检查，本轮未运行，因此新配色与详情页在真实窗口中的视觉效果尚未人工确认。
2. **详情页的 GUI 交互未做端到端验证**：当前只有纯模型单测与源码契约检查，未在打包或 Electron 窗口中实际点击播放/选集。
3. **其余页面尚未接入 `src/ui` 组件库**：首页、发现、搜索、播放器、剧库、下载、追剧、设置仍使用原有类名与旧变量（视觉已随 token 更新），组件替换属于 S2.2/S3。
4. **`src/ui` 第二批组件未开始**：Modal、Sheet、Drawer、DropdownMenu、Toast、PosterGrid、EpisodeGrid 等留给后续子阶段。
5. **详情页「相关推荐」未实现**：没有可复用的真实推荐接口，未用假数据填充。

### 12.5 新增风险与处理

| 风险 | 处理 |
|---|---|
| 测试桩按默认导入识别页面，路由表外置会破坏既有桩 | 路由表内联 `App.jsx`，并加检查防止再次外移；`check-routes.cjs` 守护 |
| 浅色调色板变更影响既有对比度断言 | 已由 `check-ui-theme-tokens.cjs` 全量复核；深色主题未改 |
| 路由表条目格式被既有断言依赖（manager→account 相邻、设置组顺序） | 以固定单行元数据格式保留，`check-routes.cjs` 与既有测试同时约束 |
| `src/ui` 组件与旧类名并存期间的样式冲突 | 组件统一 `mc-` 前缀，不覆盖既有类名 |

## 13. S2.2 实施记录（2026-12-27）

### 13.1 顺序与第一部分修复

本轮先构建 S2.1 并实际启动 Electron 45.5.0 的 `main.js` / `dist-react`，完成原有窗口检查，再推进首页和发现页接入。工作副本为项目内 `repo/`；沿用并保全原有未提交的 S2.1 成果。临时资料与截图保存在项目内 `.local/analysis/s22/`，不进入公开资产。原有 `check-ui-theme.cjs` 自带的短期 profile 位于系统临时目录并由脚本清理；本轮新增验收入口的 profile 和证据均位于项目内。

| 问题 | 修复与证据 |
|---|---|
| 语义 Token 已定义但没有进入实际样式入口 | 真实窗口读取 `--mc-accent`、`--mc-focus-ring` 为空，按钮焦点 outline 为 none；`src/ui/ui.css` 导入 `tokens.css`，窗口确认浅色强调色 `#c8383d`、深色 `#e04459`、焦点和间距有效；新增样式打包回归 |
| 详情切剧时仍显示前一部的信息 | `loadedId`、活动状态、请求版本和取消控制隔离加载及播放；新 ID 不渲染旧数据，晚到响应不能替换当前剧集 |
| 正常详情缺返回、按钮文案与续播行为不符 | 所有状态提供返回；`App.jsx` 保存来源页，首页进入显示“返回首页”；续播依据只读观看记录，首次播放选择首个未锁定分集 |
| 缺简介时可能一直显示正在读取 | 简介读取有界；接口缺失/内容缺失显示未提供，请求失败显示实际错误，不补造数据 |
| 独立详情丢失真实锁定状态 | 模型保留 locked，锁定分集禁用，全部锁定时禁用主按钮并提示来源平台解锁 |
| 隐藏详情路由没有侧栏选中态 | 侧栏按当前路由所属组判断选中，详情仍不新增永久页签 |
| 共享组件状态与响应式缺口 | 标题 ID、操作区换行、长标题收敛；海报加载失败占位、切换封面重试、禁用/忙碌状态；搜索输入属性透传 |

独立窗口辅助启动曾因启动器退出后关闭标准输出管道触发 EPIPE 原生对话框；已改为日志重定向的独立启动并恢复验收。这是本轮测试启动方式的问题，未修改 `main.js`。

### 13.2 第二至第四部分交付

| 子阶段 | 修改文件 | 结果 |
|---|---|---|
| 首页组件化 | `Home.jsx`、`Home.css`、新增首页行为测试 | 实际使用 PageHeader、SectionHeader、PosterCard、Badge、Button、EmptyState、Skeleton、ProgressBar、Chip；真实加载、缓存、订阅和直接播放保留；热播卡增加独立详情次级入口；离开/卸载时将取消信号传入现有播放helper，阻止晚到目录继续发起播放 |
| 发现页组件化 | `Browse.jsx`、`Browse.css` | 共享标题、海报、标签、骨架和空状态；保留原生交互外壳及旧类名，分类/题材/分页使用统一样式与可访问状态；抽屉保留立即播放和下载，另增独立详情入口 |
| 搜索框统一 | `SearchPanel.jsx`、`HongguoDownload.css` | 既有真实搜索输入复用共享样式，保留 input、ref、联想、原生事件与真实搜索；发现页仍跳转既有搜索页面，不新增假搜索 |
| 详情完善 | `SeriesDetail.jsx`、`SeriesDetail.css`、`seriesDetailModel.mjs`、`App.jsx`及新增行为测试 | 真实海报/背景/简介/集数/完结标记、返回来源、首播/续播、锁定状态、560px 单列与420px选集收敛；没有真实接口支持的类型和推荐内容继续不展示 |

`Player.jsx`、播放预加载桥、下载队列、NAS、更新算法、账号、代理算法、`data.json` 结构均未修改；发行配置仅同步版本和上一正式安装器测试基线。没有改动或跳过既有测试，没有增加依赖，没有开始 S4/S5。

### 13.3 自动化测试（独立于 GUI）

- 首轮 `npm test`：830/830 单元测试、128 项平台检查通过，日志 `.local/analysis/s22/npm-test.log`；最终整轮日志 `.local/analysis/s22/npm-test-release.log`。
- 最终 `npm test`：839/839单元测试、128项平台检查通过，退出码0；包含首页取消保护、搜索框样式和6.54发行配置。
- `npm run build:react`、UI Token / UI 组件（13/13）/ 路由 / 详情 / 主题对比度检查均通过。Vite 配置加载方式与大包告警仍存在，构建退出码 0。
- 新增详情行为、组件接入与样式入口测试共18项通过；首页接入行为9项通过。测试桩与源码契约检查不计作真实窗口或实播。
- 升级版本号后首轮整测因发行守卫固定6.53而失败；同步6.54目标并追加版本排序矩阵，未删除断言、未跳过测试。版本比较覆盖8649组，安装器配置检查通过。生产依赖 `npm audit --omit=dev` 为0漏洞；GitHub开放Issue/PR及三类安全告警均为0，远端只有main。

### 13.4 真实 Electron GUI 验收

| 层级 | 已执行结果 | 边界 |
|---|---|---|
| 旧窗口基线 | `check-ui-theme.cjs --baseline --output-dir .local/analysis/s22/before`：浅/深11页共22个页面截图、总30张，0横向溢出、0渲染错误；系统主题与显式主题均生效；侧栏折叠、命令面板、发现抽屉与代理弹窗焦点检查通过 | 该旧脚本不包含独立详情、不播放媒体 |
| 独立详情 | 实际点击发现卡片→抽屉→独立详情，真实标题/简介/99集/完结状态显示；浅深Token计算值、焦点环、正常返回和首页来源返回均确认 | 源码构建窗口，非安装版 |
| 首页/发现接入后 | 首页1个共享PageHeader、4个SectionHeader、6个PosterCard和真实观看进度；发现15个真实卡片/共享海报，实测海报宽高比约0.7500；无嵌套button、无页面横向溢出 | 最终脚本在搜索样式统一后重新构建执行 |
| 窗口尺寸 | 三页×浅深两主题×900×620/100%、900×620/150%、1100×760/100%、1440×900/100%，24个尺寸主题页面组合无横向溢出 | 为真实窗口尺寸/缩放，不用浏览器模拟冒充 |
| 最终可复现验收 | `node scripts/verify-modern-cinema.cjs --output-dir .local/analysis/s22/repro-final-3 --playback`：47项GUI检查全部通过，0失败/0受阻；27张截图；真实鼠标hover/按压active、键盘focus、disabled、loading spinner/骨架、侧栏、滚轮、弹窗Tab/Escape/返回焦点、详情返回均通过 | 证据中的GUI与playback分别列出 |

截图与JSON位于 `.local/analysis/s22/`。截图文件名仅用于定位证据，结论以当次 JSON 中实际页面、主题与状态为准；加载态截图不作为完整详情成功截图。

### 13.5 实际播放验收（独立于 GUI/安装）

- 本轮从红果实时目录随机选取并读取真实剧集，抽查《再婚关系》69集目录；后续在当前返回的《一品布衣5：入蜀篇》99集上完成播放交互。全程 WebContents 静音，video 设为 muted、volume=0，资料和在线缓存限本轮独立 profile。
- 第1集真实首帧与时间前进：readyState=4，时长178.421995秒；在约39.32秒切首页后媒体元素保持同一实例、暂停且保存位置，回播放器不自动误播；再从详情续播恢复到约40秒。
- 详情点选第6集，真实播放至约26.71秒，readyState=4、1080×1920、时长177.260998秒；切页保留实例并暂停是既有规则。主动重新发起播放命令可能重建媒体元素，不能与普通切页保留实例混为一谈。
- 本轮未把短时首帧/进度抽查写成整集播完或自动连播通过；未把源码窗口写成安装版逐集实播。仅 ByteVC2 分集的既有不支持边界保留。
- 最终可复现脚本随机选择《不过尔尔》第59集：1080×1920真实首帧及进度前进；切首页/发现/详情三次均保留同一媒体实例并暂停；真实记录续播再次解码。6项播放检查全通过，0失败/0受阻，与47项GUI单独统计。

### 13.6 第二批组件评估

| 候选 | 已有实现 | 本轮决定 |
|---|---|---|
| Modal | CommandPalette、Settings、DownloadManager、WatchHistory 弹窗与 `useDialogKeyboard` | 继续复用焦点陷阱、Escape和返回焦点；不另造壳 |
| Sheet | Browse 详情抽屉与既有键盘 hook | 保留抽屉下载/选集，不因独立详情删除旧功能 |
| DropdownMenu | PageMenu、ToolbarMore、原生details筛选 | 复用已有关闭/焦点规则 |
| Toast | `dm-toast` 与现有成功status/失败alert | 保持语义，不新增第二套通知系统 |
| PosterGrid | 首页与发现现有CSS Grid容器 | 共享卡片与比例足够，暂不新增布局组件 |

### 13.7 风险与待验收

- 已发出的 `playSeries` IPC 由主进程直接导航；组件可阻止后续重试/本地回调，不能宣称撤销已执行的主进程副作用。
- 页面公开数据/目录取决于真实上游响应，不能从一个剧集或一次首帧推广全平台可播；未给没有接口的数据补造字段。
- 真实安装器隔离安装、重装、6.53→6.54安装器升级与旧版应用内更新均按发行CI单独登记，尚不能由本节源码GUI结果代替。

---

## 14. S3：Windows 全页面重构与跨平台硬约束（现行基准）

更新时间：2026-12-28。S2.1/S2.2 历史验收保留在第12/13节；本节融合原 S3 草稿，取代旧架构/Sync/平台简表的并行规范。当前正式版6.55（冻结源码`c9872b04`）；S3全页面重写未开始；边界守卫已落地并随6.55发行，6.56 复跑为扫描97文件、冻结38旧文件、0新增/改动违规、26项规则自测。6.56 已建立 `src/core`（纯 ESM 共享核心）、`src/services` + `src/platform/{contracts,electron}`（服务契约与 Electron 适配）并提供单测，**尚未接入现有桌面界面**；`main.js`/`preload.js`/旧页面未改（第15节）。

### 14.1 目标、范围与不变量

S3 在保留 Windows x64 功能、数据、安全与更新链路的前提下，将现有 RED CINEMA/Modern Cinema 增量统一为内容优先、层级清晰、浏览播放顺畅、状态一致、键盘可达、浅深主题与窄窗口稳定的现代影院工作台。S2 的12个 `src/ui` 基础组件、独立详情、路由表与首页/发现接入继续复用，不重造第二套组件，也不写详情页不存在。

范围：发现/片单/搜索/详情/播放器/下载/NAS/剧库/记录/日历/账号/设置/更新/诊断/弹窗；共享壳层、语义令牌、服务契约、纯模型、焦点和错误状态；每个工作包配契约/单元/行为与视觉验收。

明确不做：其他平台客户端（6.56 Wave 1 的共享基础与源码脚手架不改变桌面范围，见第15节）、一次性主进程拆分、桌面技术栈替换、新UI框架依赖、取源算法/授权/签名/播放画像改变。现有 `preload.js`/IPC、`data.json`/会话/任务语义、NSIS/更新链、安全校验保持；新增持久化字段与迁移另设批准门，不能顺手改格式。S3不实现移动/TV/车载布局，也不因 Wave 1 源码存在而将其他平台阶段升级为已支持。

### 14.2 当前页面与组件工作包

以 `a865fd8` 源码及S2.2截图/行为证据建新基线，不直接复用6.30旧结论；缺失的真实状态截图补齐，不能用加载图当成功图。

| 工作包 | 现有落点 | S3目标与验收 |
| --- | --- | --- |
| 壳层与全局反馈 | `App`、`TitleBar`、`PageMenu`、`CommandPalette`、`SplashScreen`、`ErrorBoundary`、窗口Hooks | 统一侧栏/标题栏/命令面板/弹层/反馈；全部入口可达；窄窗/多显示器/缩放/快捷键/关闭到托盘/老板键/小窗不变 |
| 发现、片单与详情 | `Home`、`Browse`、`SeriesDetail`、`DramaFeed`、`RandomDrama`、`SeasonSwitcher`、`SequelFinder`、来源组件 | 复用S2组件和独立详情；海报/内容密度、来源标识、返回来源、缓存/分类/榜单/分页/补搜/锁定状态、取消与晚到响应回归；没有真实推荐接口就不造推荐 |
| 搜索、下载与NAS | `SearchPanel`、`HongguoDownload`、`DownloadManager`、`NasDownload` | 搜索→详情→选集→下载收敛；多源去重/排序/分页/补搜；剧→集段→分集分组、批量停止/重试/删除/合并/NAS语义不改 |
| 播放器及周边 | `Player`、`PlayerControls`、`CastPanel`、弹幕、`VideoEnhancement`、`PlaybackDiagnostics` | 画面优先、控件克制；切集/首帧/续播/倍速/全屏/PiP/DLNA/弹幕/兼容转码/选集分隔条回归，不改播放与取源内核 |
| 剧库、记录、日历与账号 | 本地剧库视图、`WatchHistory`、`ReleaseCalendar`、`CommunityPanel`、`AccountManagement` | 收藏/追剧/已看/日历/官方记录来源清楚；批量移除只删记录；账号扫码/登出/进度授权边界不变 |
| 设置、更新与诊断 | `Settings`及外观/更新/老板键/快捷键子页、`AppUpdateNotice`、`ReleaseNotesList` | 设置搜索/分组/危险确认、键白名单/代理回滚/主题缩放/更新边界回归；诊断不泄露Cookie/凭据/签名媒体地址/本地路径 |

### 14.3 新建与改造文件的合并硬门槛

以下对页面、组件、Hook、helpers、纯模型、入口和传递依赖同样生效，不以扩展名/文件名躲避；旧违规仅可按14.4冻结，不存在“全仓净减少即可”的豁免。

| 编号 | 约束 | 验证 |
| --- | --- | --- |
| R1 业务归属 | UI只渲染、持有交互状态、派发意图；来源规则、播放/下载状态机、同步冲突、更新判断在纯模型/core或服务用例，不维护第二套持久化真相 | 评审+纯规则单测；静态扫描不能证明业务已解耦 |
| R2 无Node依赖 | 前端不导入Node内置模块（含`node:`）、Electron；不使用`require`、`process`、`Buffer`、`__dirname`等；系统能力调服务；core无DOM/window/localStorage副作用 | 边界守卫+浏览器可运行/纯函数测试，追踪本地传递依赖 |
| R3 无直接桥 | 仅`src/platform/electron/`可访问`window.electronAPI`/IPC；不得用别名、解构、globalThis、计算属性、window.require或另造全局桥规避 | 守卫违规列表+冻结SHA-256；新增/改造文件零违规 |
| R4 服务边界 | 页面只消费AppServices契约与共享模型；Electron适配器仅传输/映射；`src/main.jsx`仅composition导入并注入，`App.jsx`无特权；core/services不导具体平台或其重导出 | 假服务注入页面测试+契约依赖检查；纯契约目录仍扫描Node/桥 |
| R5 数据模型 | 统一Series/Episode/DownloadTask/PlaybackProgress/UserSettings等DTO与字符串ID，模型可序列化、缺省兼容，平台路径为不透明句柄 | 序列化往返/长ID/缺字段测试；不把原始路径、凭据放入UI业务状态或同步载荷；允许脱敏展示路径与任务字节摘要 |
| R6 令牌 | 优先复用`src/ui`、`src/ui/tokens.css`的`--mc-*`别名与`src/index.css`语义令牌；浅/深同时定义、对比度达标，间距/圆角/阴影不另造字面量 | 主题/布局守卫+CSS评审；既有玻璃字面量特例须登记，`.input-field`不用background简写，不叠双焦点描边 |
| R7 错误 | 统一`{ok:false,error:{code,message,retryable}}`，可加脱敏details/source；UI按码呈现用户文案和重试/取消/设置，CANCELLED不弹普通错误 | 成功/业务失败/取消/权限/能力缺失测试；禁止透传异常message/stack/URL/Cookie |
| R8 接口 | DTO/方法/事件/取消requestId/幂等/能力查询统一；订阅返回退订，卸载退订与忽略晚到结果；AbortSignal仅本地，不裸序列化过IPC | 每域契约测试；不以取消承诺撤销已执行主进程副作用；不新增私有storage key/隐式JSON字符串透传 |
| R9 可访问性 | 全键盘路径、焦点可见/陷阱/归还、图标名称、拖拽键盘替代、reduced-motion；关键操作不只hover可见 | 专项键盘/焦点与真实窗口测试，不以静态守卫代替 |
| R10 安全与隐私 | CSP/contextIsolation、IPC sender/frame、外链白名单、路径归属、诊断脱敏不弱化；服务复用既有校验 | 安全专项；无eval/远程脚本/未校验外部URL，秘密不进日志/renderer持久化 |

### 14.4 渐进实施与边界守卫

- 目标目录按S3实际需要建立：`src/core/`纯模型/选择器/规则/错误码/迁移函数；`src/services/`契约/Hook/业务用例；`src/platform/electron/`包装旧桥；`src/platform/contracts/`、`types/`、`interfaces/`仅纯契约。不整体搬main.js，不把业务逻辑塞入适配器。6.56 已建立 `src/core`、`src/services`、`src/platform/contracts`、`src/platform/electron` 并提供单测（第15节），但旧页面尚未改为经服务访问，S3 迁移仍按工作包逐个接入。
- `scripts/check-platform-boundaries.cjs`与`scripts/platform-boundary-baseline.json`为本轮新增静态门禁。扫描`src`非native/store/测试的JS/JSX/MJS/CJS/TS/TSX（含ui/pages/helpers/core/services、未挂载页面）并追踪本地间接依赖；main/preload/native/store仅按既有主进程边界保留，不是前端绕行目录。实测扫描77文件、冻结38个既有违规文件；规则用esbuild解析并追踪类型导入，26项正反/CRLF/依赖/别名自测通过；新增文件与改动旧文件均实测会被拦截。
- baseline冻结既有违规文件SHA-256及违规清单。**只有字节未修改旧文件可暂留；任何新建、移动改名、改造文件必须零违规**，不能通过删一处加一处净零、改行号/别名/搬helper绕过。删除违规后的干净文件可移出清单；不得自动重生成baseline“认领”新违规。基线变更须显式评审与迁移证据。
- `src/main.jsx`仅可导入具体适配器用于composition，不豁免自身Node/桥；`App.jsx`与其他组件相同。纯契约目录仍禁Node/桥，跨层重导出按依赖图追踪。静态分析有局限，生成代码/动态路径等不能当成绕行许可，需人工评审。
- 当前源码统计：main6588行、preload302行/147顶层方法或订阅器、114个IPC注册；前端34文件引用window.electronAPI、静态具名点调用128方法；组件纯mjs11个。统计范围见架构1.1，别名/动态调用以实际迁移清单补齐，不能用“128映射完”冒充穷尽。
- 旧组件未触碰时不批量改写；触碰某页前先批准该工作包范围与不变量，再将该文件全部数据访问经服务接入，不允许用“只改样式”继承违规。必要时先做独立适配提交再改页；不删除/放宽既有测试。

### 14.5 服务契约与设计方向

服务域统一`catalog/search/playback/downloads/library/account/settings/update/diagnostics/system`，`sync`仅P10启用；能力不足返回明确不支持，不返回假成功。成功`{ok:true,data}`；失败`{ok:false,error:{code,message,retryable,details?,source?}}`；取消码CANCELLED、用户安全文案、retryable=false。页面不导适配器，测试以props/假服务完全驱动；事件用稳定名称和纯DTO，返回off并在卸载调用。

视觉延续S2暖中性底/深炭文字/克制红重点，浅深语义令牌、内容层级、状态色、媒体遮罩/焦点一致。窄窗优先保证可达可读，桌面保留标题栏/侧栏/多栏/缩放；播放画面优先、控件/选集/分隔条位置稳定。加载/空/失败/取消/离线/代理/权限/能力不支持都有恢复动作；不造片单、假成功或不存在推荐。短轻动效且可降级；令牌按语义命名，但不提前实现移动/TV布局。

### 14.6 S3工作阶段与退出条件

| 阶段 | 交付 | 退出条件 |
| --- | --- | --- |
| S3.0 基线与契约 | 承接S2.2页面/截图/行为，补齐状态；静态边界门禁/冻结清单；core/服务/适配映射与错误码清单 | 静态门禁及正反例可运行；新改零违规；契约实现仍未完成项显式列出；范围评审（6.56：共享核心/服务契约/Electron 映射与单测已就绪，静态门禁 97 文件/0 违规；旧页面尚未接入，状态/截图补齐未完成） |
| S3.1 设计系统与壳层 | 复用12基础组件；按13.6先评估已有Modal/Sheet/菜单/Toast，不重造；标题栏/侧栏/页面框架 | 浅深/窄窗/缩放、键盘/焦点、窗口集成与快捷键不回归 |
| S3.2 发现、片单与详情 | 对已接入S2页做服务化及剩余片单/来源视图 | 真接口/缓存/分页/取消/锁定/返回来源一致，失败可恢复 |
| S3.3 搜索、下载与NAS | 搜索筛选/详情下载/三级任务/批量/NAS | 多来源/排序/补搜/任务状态/重试/删除/合并/路径归属回归 |
| S3.4 播放器与周边 | 播放区/控件/选集/分隔条/弹幕/投屏/PiP/诊断 | 首帧/切集/续播/全屏/PiP/兼容模式专项，主进程媒体/取源协议不改 |
| S3.5 剧库、记录与账号 | 收藏/追剧/日历/记录/社区/账号 | 历史分组/批量/提醒/官方账号进度来源边界不变 |
| S3.6 设置、更新与诊断 | 设置导航/搜索/危险确认/子页/更新/诊断 | 设置校验/代理回滚/主题缩放/更新与安全边界回归 |
| S3.7 回归与候选 | 全页视觉/键盘/长列表性能/Windows候选 | 既有测试全保留；新检查通过；真实安装/重装/上一正式版升级按层分别验收；未验收项明示 |

不作日期承诺；后一页面不得绕过服务边界抢写业务。P0只建立边界并保Windows；深拆与非桌面客户端按路线图另立项。

### 14.7 验证与每页完成定义

6.53的807单元+124平台检查是历史基线；S2.2已记录839+128、47 GUI与6播放检查见第13节，均不是本轮重跑。当前候选实际结果另附回执，测试数量可新增但不能删断言/跳过现有测试来达标。

必须执行：`npm test`、生产构建、`node scripts/check-platform-boundaries.cjs`及其负例；服务每域成功/业务失败/取消/退订/晚到响应映射；模型序列化/缺省/旧数据/长ID；令牌/布局/安全守卫。业务归属、Token/a11y必须专项评审测试，静态门禁不能代替。真实窗口覆盖浅深、窄窗、缩放、键盘焦点/弹层和关键页面状态，截图与日志绑定提交/环境；Windows候选安装/重装/升级、实播与Win10实机各自登记，不借源码GUI或共用资产冒充。

每页/组件完成：数据走服务、无Node/桥/传递依赖违规；新增规则有纯模型测试；语义令牌与浅深/窄窗/缩放通过；加载/空/失败/取消/权限/不支持齐全；键盘/焦点/名称/降级动效正确；原功能/数据/更新/安全不回归。影响平台能力或共享契约时同提交更新架构/矩阵/Sync设计；否则不借UI重构升级其他平台状态。

### 14.8 风险、阶段依赖与范围保护

| 风险 | 应对 |
| --- | --- |
| 重构播放/下载高频链路回归 | 工作包前锁定行为/数据基线，先包装旧IPC，不同时改主进程；专项与真实分集抽查 |
| 服务层成为第二main或绕行helper | core承载纯规则、适配器仅映射；守卫含间接依赖，人工审查业务归属 |
| 冻结清单被自动刷新掩盖新增违规 | SHA-256+违规双锁；未改旧文件才可留，改造零违规；变更基线需评审，不以净数抵消 |
| Token/焦点/输入背景漂移 | 复用S2语义别名与现有守卫，浅深实际窗口及a11y专项 |
| 计划覆盖历史或声称候选已发布 | 第12/13节保持原验收与边界；本节只写S3现行计划，正式/源码/目标分开 |
| 平台或同步范围蔓延 | P1–P10按阶段门，P3–P9预留Sync但不依赖其发布，P10后逐端启用；只规划不跨平台重写 |

S3产物是Linux/macOS桌面和Web等后续平台的前置资产，不是支持证明。iOS不可复用Node/任意子进程但可另评估FFmpeg库；TV用专用焦点/首页；AAOS按驻车视频类别及UX限制；HarmonyOS按系统版本及候选工具链独立评估。所有平台继续共享模型/协议/错误/品牌，而非同一UI或二进制；智能手表不开发。

---

## 15. 6.56 Wave 1 跨平台实施记录（2026-12-28，候选）

本节记录 6.56 候选在 S3 边界内新增的共享代码与验证，不代表 S3 页面迁移或任何非 Windows 平台已支持。状态与发布结果以 [release-6.56.md](release-6.56.md)、[platform-support-matrix.md](platform-support-matrix.md) 为准。**2026-12-30 更新**：v6.56 Windows x64 已正式发布（发布 `52646260986`、6.55→6.56 应用内更新 `52646741512`），CI `52548201570`/`52548201661`/`52548269755`/`52548269727` 全绿；Linux/Web/Docker/Android 真实工件以 `v6.56-beta.2` 预发布；Apple/Harmony 静态门禁 22 项。下段 2026-12-28 的「未编译/未构建」仅描述当时源码阶段，不作为当前证据。

### 15.1 已落地

- **共享核心**：`src/core/` 纯 ESM 模块（`result`、`version`、`models`、`library`、`playback`、`downloads`、`settings`、`search`、`update-policy`、`logging`、`capabilities`、`sync/`）；84 项核心测试 + 43 项同步核心测试通过；不依赖 Node/浏览器全局。
- **服务契约与 Electron 适配**：`src/platform/contracts/`（11 域 31 方法、12 事件、12 端口与能力键）、`src/platform/electron/`（旧 `electronAPI` 返回值/错误/取消/事件统一信封，27/31 方法映射真实 API，4 个无对应实现显式返回不可用/占位）、`src/services/app-services.mjs`；40 项测试通过。**未改 `main.js`、`preload.js`、`src/main.jsx`、`App.jsx` 或既有页面。**
- **Sync 参考实现**：`src/core/sync/`（协议、冲突、客户端引擎）、`server/sync/`（单用户单命名空间原型）、`conformance/sync/`；60 项测试通过（含 17 项真实 HTTP e2e）；未接客户端、无 TLS/限流/多用户。
- **无头服务端与 Web/PWA**：`server/`、`Dockerfile`、`docker-compose.yml`（28 项服务端测试 + 本机 HTTP 冒烟）；`web/` React 原型（70 单元 + 49 项构建/PWA/静态检查，`dist-web` 构建通过，Electron 无头冒烟）；未在真实浏览器矩阵/真实媒体验证，Web 未接 Sync、无本地下载。
- **原生源码脚手架与桌面构建配置**：`clients/android`、`clients/apple`、`clients/harmony` 仅静态结构检查，**未编译、未安装、未实机**；`package.json` 新增 `build:linux`/`build.linux`、`build:web`/`dev:web`/`start:server`，`.github/workflows/platform-artifacts.yml` 提供 Linux 工件/Web+Docker 构建 job 与 macOS 手动开关；本机无 Docker/Gradle/Xcode/DevEco，未构建桌面新包。
- **静态门禁**：`check-platform-boundaries` 复跑扫描 97 文件、冻结 38 旧文件、0 新增/改动违规、26 项规则自测通过；新增检查脚本（8 个）全部接入 `npm test`，平台检查 129→137。

### 15.2 未做与限制（不得写成完成）

- S3 页面迁移、旧桥退场、业务层接入 UI、数据格式迁移均未开始；S3.0 的“状态/截图补齐”仍待做。
- 原生端未消费 `conformance/sync` 夹具，无编译/单测执行环境、无签名/商店/安装包；`:automotive` 无播放器；Android 播放器未接后台服务。
- Docker 镜像未实际构建/运行；Linux/macOS 包未构建；Web 未真实浏览器/真机/真实媒体验收；同步未真实多设备/HTTPS 部署联调。
- 上游搜索本机 HTTP 444，真实内容与媒体未验证；npm audit 本轮未取得结果。
