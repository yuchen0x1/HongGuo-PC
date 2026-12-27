# 红果短剧 Modern Cinema 升级实施计划（阶段一：审计与规划）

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

## 2. 目标架构（阶段四蓝本）

### 2.1 分层

```text
renderer/features/*      页面与交互（按 9 大页面域组织）
renderer/ui/*            统一设计系统组件（唯一实现）
preload/*                受信桥（保持现有 API，新增命名空间按模块追加）
ipc/contract/*           通道注册表 + 入参/出参校验 + 错误码
services/*               业务服务（纯逻辑优先，可注入依赖）
platform/*               平台适配层（fs/secret/player/updater/windowing/notify）
data/*                   存储、迁移、同步状态（不污染 data.json 结构）
```

### 2.2 服务划分与现有代码归属

| 服务 | 承接现有模块 | 拆分方式 |
|---|---|---|
| 内容服务 `content-service` | `hongguo.js`、`hongguo-search.js`、`hongguo-app-*`、`catalog.js`、`series-search.js`、`public-details.js` | 先抽 façade，再按搜索/目录/详情/排行分文件 |
| 播放服务 `playback-service` | `playback-manager.js`、`playback-v5.js`、`playback-profiles.js`、`playback-signature.js`、`playback-device.js`、`official-web-playback.js`、`media-access.js`、`hls-media.js`、`app-source.js` | **只搬调用关系，不改算法与常量**；`Player.jsx` 内核保持原样 |
| 下载服务 `download-service` | `main.js` 下载队列段、`download-quality.js`、`download-queue-health.js`、`download-error.js`、`merge-*` | 队列状态机独立成模块，IPC 不变 |
| 来源适配 `source-service` | `custom-source.js`、`media-sources.js`、`xifan.js`、采集源 | 统一 `SourceAdapter` 接口（分类/搜索/详情/分集/取流能力声明） |
| 用户数据 `userdata-service` | `store.js`、`portable-data.js`、`account-session.js`、`account-web-login.js` | 存储不动，外包一层 repository |
| 观看历史 `history-service` | `watch-history.js`、`historyGroups.mjs` | 读写与分组分离 |
| 追剧服务 `follow-service` | 现日历与收藏片段 | **新建**，落在 `data.json` 旁挂文件或 `settings` 下新增字段（走迁移） |
| 文件管理 `files-service` | `nas-export.js`、`text-export.js`、`web-media-guard.js`、删除边界逻辑 | 统一路径身份校验 |
| 更新服务 `update-service` | `app-update*.js`、`release-notes.js` | 原样搬迁 |
| 平台适配 `platform/*` | 现有 `process.platform` 分支、窗口、托盘、DPI | 按平台能力声明，见第 6 节 |

### 2.3 IPC 与错误规范（新增部分）

- 通道命名：`<domain>:<action>`（保留旧连字符通道为别名，不删除）。
- 统一返回包：成功 `{ ok: true, data }`；失败 `{ ok: false, code, message, detail? }`；旧通道继续返回原结构，由 preload 适配。
- 错误码表集中在 `ipc/contract/errors.js`，与现有中文用户提示解耦。
- 日志：主进程统一 `platform/log`，字段脱敏（沿用 `diagnostics.js` 规则：不落密码、媒体签名地址、本地绝对路径）。
- 生命周期：每个服务暴露 `init(ctx)` / `dispose()`，注册表统一回收；渲染层页面卸载对应释放订阅。

---

## 3. 数据兼容与迁移方案

**硬约束：`data.json` 已有字段名、类型、语义一律不改；只做加法。**

1. 引入 `schemaVersion`（缺省视为 1），写在 `data.json` 内。
2. 迁移器 `data/migrations/<n>.js`，单向、幂等、只增键；启动时按序执行。
3. 迁移前强制：写入 `data.json.bak` 镜像 → 复制 `data.json.pre-migrate-v<n>` → 校验 → 原子替换。
4. 任何迁移失败：保留原文件、暂停保存、沿用现有错误通道提示，不静默降级。
5. 多端同步状态放独立文件 `sync-state.json`（设备 ID、各实体 `rev`、墓碑、待推送队列），不写入 `data.json`。
6. 便携版、账号加密文件、代理密码密文格式保持现状，不做迁移。
7. 禁止：直接从持久化对象删键、改类型、改数组元素结构；如需替换，新增字段并保留旧字段双读双写至下一个大版本。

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

## 5. 多端同步协议 v1（设计稿，未实施）

- 实体：`favorites`、`follows`、`watch_history`、`playback_progress`、`preferences`、`devices`。
- 设备身份：首次启动生成 `deviceId`（UUID v4），存 `sync-state.json`，不写入 `data.json`。
- 记录结构：`{ entity, id, fields, rev, updatedAt, deleted?, deviceId }`；删除写墓碑，不物理删。
- 冲突：同一记录按 `updatedAt`（Lamport 计数兜底）比较，时间相同按 `rev`，再相同保留双方并标记冲突待用户处理。
- 离线：本地先行，`sync-state.json` 记录待推送队列；联网增量拉取/推送，失败按指数退避。
- 凭据：同步令牌走系统安全存储（`safeStorage` / Keychain / Android Keystore），不进日志与导出。
- 下载文件本身不参与同步，仅同步元数据与观看进度。

---

## 6. 多平台适配策略

| 平台 | 形态 | 适配要点 |
|---|---|---|
| Windows 10/11 | 现有 Electron 主战场 | 保持现状，签名缺口单独跟踪 |
| Linux | Electron | 文件对话框、托盘、Wayland 解码、密钥环需适配 |
| macOS Intel / Apple Silicon | Electron | 恢复签名与公证链，Keychain 替代 safeStorage 细节 |
| Android 手机 / 平板 / 折叠屏 | 新客户端 | Media3 播放、触控手势、后台下载、分屏与折叠态布局 |
| iOS / iPadOS | 新客户端 | 独立架构，AVPlayer，多窗口布局 |
| Android TV / Fire TV | 新客户端 | 遥控器 D-Pad 焦点引擎、10-foot UI、Leanback 启动器 |
| Android Automotive | 新客户端 | 驾驶态最小化布局、语音优先 |
| Apple TV | 新客户端 | tvOS Focus Engine，顶部悬停式导航 |
| HarmonyOS | 新客户端 | ArkUI + 分布式能力适配 |
| Web / PWA | 能力降级 | 仅浏览与资料管理，下载/播放受浏览器限制 |
| Docker / NAS | 无头服务 | 队列与取源服务化，无桌面窗口 |

统一原则：共享业务规则与数据协议，各平台只实现 `platform/*` 适配层，不缩放桌面 UI。**智能手表不纳入任何版本。**

---

## 7. 分阶段执行与门禁

| 阶段 | 交付物 | 退出门禁 | 状态 |
|---|---|---|---|
| S1 审计与计划 | 本文档 + 可复现基线 | 807 单测 + 124 平台检查 + 构建通过 | **已完成** |
| S2 回归基线与设计系统 | S2.1：token 语义层 + 12 个基础组件 + 路由表 + 独立详情页；S2.2：首页、发现和详情接入与真实窗口验收 | 旧页面回归全绿 + 浅/深两套主题验证 | S2.2 已完成；其他页面接入归后续S3，详见第13节 |
| S3 逐页面重构 | 九大页面域 + 独立详情页 | 每页重构后跑对应检查并人工核对交互 | 未开始 |
| S4 业务架构与平台接口 | 服务层拆分 + IPC 规范 + 迁移框架 | 旧 IPC 别名全保留，807 项回归不降 | 未开始 |
| S5 多平台客户端 | Android/iOS/TV/Web/Docker 等 | 每平台独立发行记录 | 未开始 |
| S6 多端同步与统一发布 | `sync-state` 落地 + 同步端点 | 冲突/离线用例通过 | 未开始 |
| S7 构建与真实验收 | 安装、实播、扫描、设备实测 | 真实安装版逐集实播通过 | 未开始 |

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

- 当前正式版 `6.53.0`；下一轮 bump 到 `6.54.0` 时必须同步把 `previousRelease` 改为 `6.53.0`（SHA-256 `f42d342467d4b92422dfc7b434565ddf4cc5629152dadfa03aef8589f00f7bdd`）。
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
