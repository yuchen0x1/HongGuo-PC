# HongGuo 跨平台架构：现状审计与目标边界

更新日期：2026-12-30（北京时间）。
源码审计来源：`a865fd8`（S2.1/S2.2）；当前正式版为 6.57（`v6.57`，冻结源码 `79bd329e`，Windows x64；6.56→6.57 应用内更新 `52758958497` 通过）。`v6.54` 已冻结但 Windows 候选失败、未发布，标签不移动。**跨平台实施 Wave 1 的其他真实工件以预发布 `v6.56-beta.2` 提供**（6.56 回执见 [release-6.56.md](release-6.56.md)，6.57 回执见 [release-6.57.md](release-6.57.md)）：第 1–8 节的审计与目标边界保留，6.56 已落地的实现范围、位置与限制见第 11 节；实现存在不等于已接入桌面界面或平台已支持。
关联文档：[平台路线图](platform-roadmap.md) · [平台支持矩阵](platform-support-matrix.md) · [S3 现代影院升级计划](modern-cinema-upgrade-plan.md)。

本文区分**源码事实**、**目标架构设计**和**尚未实现的协议**。目标架构是后续增量迁移的边界，不代表这些模块已经存在；本轮不进行大规模跨平台重写，也不改变现有 Windows 版本的运行路径和数据格式。6.56 的新增代码为共享核心/服务层/Sync/服务端/Web/原生脚手架的候选实现，桌面运行路径（`main.js`、`preload.js`、现有界面）未改。

## 0. 结论摘要

1. **桌面端继续保留 Electron + React。** 当前正式支持平台只有 Windows x64（Windows 10/11 共用安装包）。Linux、Web、Docker 与 Android 系有预发布候选包，macOS、iOS、tvOS、HarmonyOS 仅有源码；均非正式支持，必须按路线图和矩阵据实记录。
2. **当前桌面运行代码仍不是跨平台共享核心。** 审计快照中 `main.js` 6,588 行，同时承担 Electron 生命周期、窗口/托盘、114 个 IPC 注册、取源、播放、下载队列、文件系统和更新；`preload.js` 暴露 147 个 `electronAPI` 方法/订阅器；渲染层 34 个文件使用了其中 128 个不同方法。界面直接依赖全局 `window.electronAPI`，没有可注入的业务服务层。6.56 已**新增**独立于旧界面的 `src/core`、`src/services`、`src/platform/{contracts,electron}`，但桌面界面尚未迁移接入（第 11 节）。
3. **已有可复用资产，但边界不完整。** `src/native` 中多数内容、目录、搜索、播放来源、错误分类模块不直接依赖 Electron；当前渲染层已有 11 个纯 `.mjs` 模型（6.53 为 10 个，S2 新增 `seriesDetailModel.mjs`）。S2.1/S2.2 已实现 `src/ui`、独立详情与首页/发现接入；6.56 前尚无 `src/core`/`src/services`/`src/platform/electron` 目标分层，现已创建共享核心与服务层候选实现（第 11 节），旧业务规则仍与主进程闭包、JSON 持久化和系统能力耦合，不能视为已迁移。
4. **平台差异不能靠分支堆叠。** `main.js` 与 `src/native` 非测试 `.js/.cjs` 有 38 处 `process.platform` 文本引用（含注释；统计于 `a865fd8`），包含 `win32` 托盘/便携/更新/GPU 检测、`darwin` 窗口/Dock、Windows x64 更新限制等。Linux 基本未验证，macOS 仅有历史发行和残留构建配置。
5. **同步协议已有 JS 参考实现，但未接入客户端。** 本地是单个 `data.json`（设置、任务、剧集档案、播放进度、合并任务）加 `localStorage` 界面状态；`data.json` 没有顶层 schema 版本、设备 ID、数据版本号或删除墓碑。6.47 起的官方账号播放进度读取/上传是**平台账号能力**，不是 HongGuo Sync。6.56 新增 `src/core/sync`、`server/sync` 与 `conformance/sync`（协议 v1 参考实现与单命名空间单用户服务端，60 项测试通过），但**未接入任何客户端界面**，无 TLS/限流/多用户，不宣称可用（第 11 节）。
6. **目标架构：共享核心 + 平台适配层 + 按设备形态分化的 UI。** 新代码从 S3 起必须遵守服务边界、纯数据模型、统一错误与 Design Token；Electron 的 Node API、IPC、preload 和 `window.electronAPI` 只存在于 Electron 适配层，不得成为共享接口。原生平台通过同一份协议规范与一致性夹具实现核心规则，不强制所有平台共用同一 UI 框架或同一语言实现。
7. **6.56 Wave 1 候选实现**：共享核心（纯 ESM，9 个模块 + 84 项测试）、服务契约与 Electron 适配（31 方法/12 事件，40 项测试，4 个方法暂无对应实现返回 UNSUPPORTED/NOT_IMPLEMENTED）、Sync 参考实现（60 项测试含 17 项真实 HTTP e2e）、无头服务端（28 项测试）、Web/PWA 原型（70 单元 + 49 项构建/PWA/静态检查）；Android 当前源码已把 MediaController 接到 PlaybackService，接入本机进度续播/后台采样，并在分集详情就绪后再准备媒体项（修复 `vidIndex=0` 后台进度竞态），通过 core 21 + app 7 JVM 测试及三个 debug APK 核验；Apple/HarmonyOS 仍为源码脚手架与静态结构检查。所有平台仍无 Android/Apple/HarmonyOS 目标设备验收，非正式支持；该 Android 源码增量随 6.57 源码发布，未生成新的平台工件。

## 1. 现状审计

### 1.1 运行栈、构建与发行

| 项目 | 源码事实（审计 `a865fd8`，随 6.55 发行） |
| --- | --- |
| 桌面壳 | Electron `45.5.0`（`devDependencies`），主入口 `src/native/app-entry.cjs`，主进程主体 `main.js` |
| 渲染层 | React `19.3.1`、Vite `8.4.0`（依赖范围以 `package.json` 为准），入口 `src/main.jsx`、`src/App.jsx`；S2 已新增 `src/ui` 与 `SeriesDetail` |
| 运行时 | Node `>=22.12`，主进程使用 Node 内置模块、FFmpeg/ffprobe 子进程、`axios 1.23.0` |
| 构建与发行 | `electron-builder 26.18.0`；Windows x64 NSIS；当前正式资产为 6.55 安装器与 `latest.yml`；EXE 未签名 |
| 历史构建配置 | `package.json` 保留 `build:mac` 与 `mac` 配置（`minimumSystemVersion: 13.0`），但 6.2 起 macOS 不在发行范围；仓库无 Linux 打包目标 |
| 测试基线 | 6.55 同提交 CI：840 单元 + 129 平台检查（含边界守卫）；S2.2 历史记录 839 单元 + 128 平台检查及独立 GUI/播放检查，见升级计划第 13 节；6.55 未新做 GUI/逐集实播 |
| 安全基线 | 固定 `preload` 白名单、渲染层上下文隔离、CSP、IPC 发送方/主 frame 校验、外链白名单、诊断脱敏、`safeStorage` 保存账号会话与代理密码；安全存储不可用时仅本次运行保留并提示 |

统计口径：`main.js` 6,588 行、`preload.js` 302 行/147 个顶层方法或订阅器、114 个 `ipcMain.handle/on` 注册；`src` 非 native/store/测试的 `.js/.jsx/.mjs` 中 34 文件引用 `window.electronAPI`，静态具名点调用共 128 个方法（别名/动态调用另列，不能当作穷尽清单）；组件目录纯 `.mjs` 11 个。新边界守卫以冻结文件 SHA-256 与违规列表为迁移清单，而不只比较总数。

### 1.2 现有分层与服务分布

| 层次 | 位置 | 实际责任 | 跨平台判断 |
| --- | --- | --- | --- |
| 启动与桌面宿主 | `src/native/app-entry.cjs`、`main.js` | 单实例、便携资料、GPU 安全模式、窗口、托盘、协议、退出 | Electron/Windows 强绑定，仅桌面适配层 |
| IPC 与窗口桥 | `preload.js`、`src/native/renderer-security.js`、`main.js` 中 `ipcMain` | 147 个暴露方法/订阅器，114 个 IPC 注册，sender/frame 校验 | 属于 Electron 适配层，不是业务 API |
| 界面页面 | `src/App.jsx`、`src/components/*.jsx`、`src/index.css` | 发现、搜索、下载、播放器、剧库、记录、账号、设置、更新 | 桌面工作台 UI；34 个文件直接调用 `window.electronAPI` |
| 纯界面模型 | `src/components/*.mjs`（11 个；含 S2 详情模型） | 弹幕签名/来源、片单缓存、历史分组、媒体源、播放恢复、搜索排序等纯函数 | 已接近共享核心，可迁入 core 并补契约测试 |
| 业务与协议模块 | `src/native/*.js`、`src/native/*.cjs` | 红果目录/搜索/详情/播放来源、账号会话、设备、下载错误、NAS 导出、缓存、代理等 | 多数纯 Node/JS；`catalog.js` 直接使用 Electron `net`，部分规则仍在 `main.js` |
| 持久化 | `src/store.js`、`src/localLibrary.js`、`src/searchHistory.js`、`localStorage` | 单个 `data.json` + `.bak` 恢复；`safeStorage` 密文；界面偏好与缓存 | 主进程 Node 文件系统；浏览器/移动端需替换为平台存储适配器 |
| 媒体管线 | `main.js`、`src/native/hls-media.js`、`media-access.js`、`media-url-manager.js`、`Player.jsx` | 媒体代理协议、Range 缓存、HLS 暂存/解密、兼容转码、`<video>` 播放 | 依赖 Node、FFmpeg、Chromium；不能直接移植到 iOS/Web，移动端需原生播放器 |
| 更新与发行 | `src/native/app-update*.js`、`package.json`、`.github/workflows/*` | GitHub Release 校验、下载、Windows NSIS 安装；仅 Windows x64 可应用内更新 | 平台更新器需要各自适配层与清单 |

### 1.3 耦合点与迁移障碍

| 编号 | 现状证据 | 影响 | 处理方向 |
| --- | --- | --- | --- |
| C1 | 渲染层 34 个文件、128 个不同方法直接调用 `window.electronAPI`；无服务注入层 | Web、移动、TV 无法复用页面数据访问；单测只能大量桩接全局对象 | S3 起新建/改造页面通过 `src/services` 契约访问；Electron 适配器是唯一允许直接调用 `window.electronAPI` 的位置 |
| C2 | `main.js` 6,588 行、114 个 IPC 注册，业务规则与 Electron 生命周期/文件系统/`app.getPath` 混写 | 无法在非 Electron 进程复用规则；改动风险集中 | 按“纯规则/用例 → 服务接口 → 平台适配”渐进拆分；先抽被 S3 页面使用的规则，不做一次性重写 |
| C3 | `preload.js` 把业务调用（搜索、播放、下载、记录、设置）与系统调用（窗口、托盘、对话框、`safeStorage`）混在同一全局对象 | 桌面桥被误当作通用 API；平台适配边界模糊 | 服务契约按业务域分组；系统能力单独归入 `system`/平台适配器；桥只做传输与校验 |
| C4 | `src/native/catalog.js` 直接 `require('electron').net`；`app-entry.cjs`、`account-uninstall.js` 直接依赖 Electron | 这些模块不能在 Node 服务或原生平台直接使用 | 将 HTTP 传输作为注入端口；Electron 实现保留在平台层，Node 服务使用 Node 传输 |
| C5 | 38 处 `process.platform` 文本引用（非测试范围）；`main.js` 更新逻辑仅允许 `win32`+`x64`；Linux 无托盘/密钥环/打包验证；macOS 只有历史配置 | 跨平台行为不可预测；“能编译”容易被误当作支持 | 平台差异收敛到适配器；每个平台按矩阵逐项验收，禁止用 CI 构建替代实机结论 |
| C6 | 媒体链路依赖 FFmpeg/ffprobe 子进程、HLS 暂存解密、协议缓存与 Chromium `<video>` | iOS 禁止子进程；Web 无 Node/FFmpeg；Android 需 Media3；TV/车载需平台播放器与后台策略 | 播放核心只定义“取源/播放状态机”等规则；解码与媒体会话由平台播放器适配器实现；ByteVC2 仍按现有结论不支持 |
| C7 | `data.json` 无顶层 `schemaVersion`、设备 ID、数据版本号、删除墓碑；`localStorage` 39 处 get/set/remove/clear 调用散落在前端（非 native/store/测试范围） | 无法增量同步、冲突解决与可靠迁移 | 定义共享数据模型与迁移版本；同步协议按 P10 实施，但 S3 新模型必须预留稳定 ID 与可序列化字段 |
| C8 | 响应约定不统一：部分 IPC 返回 `{ success, error }`，部分直接返回值或抛异常；错误文案与码分散在主进程与 `download-error.js` | 其他平台/浏览器适配器需要重复猜测错误语义 | 统一 `AppResult`/`AppError` 契约；复用现有稳定的下载/播放错误码并建立映射表 |
| C9 | 视觉令牌只存在于 `src/index.css`（CSS 变量），`localStorage`/DOM 事件/键盘快捷键/拖拽手柄依赖桌面浏览器 | 无法直接映射到原生/触屏/遥控器界面 | 令牌语义化并可导出平台映射；S3 只做桌面工作台，不把桌面交互硬塞进移动/TV |
| C10 | 账号会话 `account-session.bin` 与代理密码依赖 Electron `safeStorage`；`store.js` 已拒绝 `basic_text` 后端 | Linux 密钥环/Android Keystore/iOS Keychain/Web 会话存储各不相同 | 定义 `SecureStore` 适配端口；各平台使用系统安全存储；Web 不落明文凭据 |
| C11 | 现有安全机制与资料恢复机制较完整（IPC sender 校验、CSP、`.bak` 恢复、脱敏诊断） | 迁移时若绕过会引入安全/数据事故 | 迁移以“保行为、保数据、保安全”为前提；平台适配层不得放松既有校验 |

### 1.4 可复用资产

- **协议与来源**：`hongguo.js`、`hongguo-search.js`、`hongguo-app-*.js`、`catalog.js`（去掉 Electron `net` 后）、`app-source.js`、`official-web-playback.js`、`playback-profiles.js` 等，构成内容数据、搜索、分集与取源规则的主要来源。
- **状态与错误**：`playback-manager.js`、`media-url-manager.js`、`download-error.js`、`playback-errors.js`、`request-signal.js`、`diagnostics.js`（脱敏字段）。
- **已验证的纯函数**：`src/components/*.mjs` 与 `src/native/*.test.cjs` 覆盖的播放恢复、历史分组、搜索排序、弹幕、片单缓存等。
- **设计规范**：`src/index.css` 的 RED CINEMA 令牌（浅/深色、间距、圆角、阴影、动效、焦点环）与 `scripts/check-ui-theme-tokens.cjs` 对比度守卫。
- **发布纪律**：版本冻结、CI 候选、安装/重装/升级验证、发行回执与“未验收即写明”的记录方式。

这些资产应被**提升为契约和共享规则**，而不是把整个 Electron 应用原样嵌入其他平台。

## 2. 目标架构

### 2.1 分层

```text
┌─────────────────────────────────────────────────────────────────────┐
│ 平台 UI（按设备形态分化，不强制共用一套界面）                         │
│  桌面工作台(Electron/React) │ 移动/平板 │ TV 10ft │ 车载 │ Web/PWA    │
└─────────────────────────────┬───────────────────────────────────────┘
                              │ 只依赖服务契约与共享模型/令牌
┌─────────────────────────────▼───────────────────────────────────────┐
│ 服务契约层 AppServices（业务用例入口，注入式，无全局 window 依赖）      │
│  catalog / search / playback / downloads / library / account /       │
│  settings / update / sync / diagnostics / system                    │
└─────────────────────────────┬───────────────────────────────────────┘
                              │ 调用纯规则
┌─────────────────────────────▼───────────────────────────────────────┐
│ 共享核心 Core（平台无关规范 + JS 参考实现 + 跨语言一致性夹具）            │
│  内容/剧集模型、来源规则、播放状态、收藏追剧、下载任务协议、设置迁移、    │
│  搜索规则、更新策略、账号协议、同步协议、错误码、日志规范、令牌语义      │
└─────────────────────────────┬───────────────────────────────────────┘
                              │ 通过端口调用平台实现
┌─────────────────────────────▼───────────────────────────────────────┐
│ 平台适配层 Platform Adapters                                        │
│  Electron(Windows/Linux/macOS) │ Android/Android TV/AAOS(Kotlin)     │
│  iOS/iPadOS/tvOS(Swift) │ HarmonyOS(ArkTS) │ Web(HTTP) │ Server(Node)│
│  文件系统/网络代理/播放器/后台任务/通知/权限/投屏/窗口/更新/系统媒体控制 │
└─────────────────────────────────────────────────────────────────────┘
```

**“共享核心”不等于“所有平台运行同一份二进制”。** JS 平台（Electron、Web、Docker/NAS 服务）直接复用参考实现；原生平台（Kotlin、Swift、ArkTS）使用同一份规范、数据字段与错误码，并以 JSON 夹具做一致性验证；是否在 Android/iOS 间引入 Kotlin Multiplatform 由 P3/P4 的技术验证决定。无论实现语言如何，对外语义必须一致。

### 2.2 边界规则

| 规则 | 必须 | 禁止 |
| --- | --- | --- |
| 核心纯度 | `core` 只包含纯数据、纯函数、状态迁移和端口接口；可在 Node、浏览器与测试环境无副作用运行 | 导入 `electron`、`fs`/`path`/`child_process`、DOM、`window`、`localStorage`、`process.platform` 分支 |
| UI 边界 | 页面/组件只负责渲染、交互状态和调用服务/Hook；通过 props/服务获取数据 | 在组件里写来源选择、下载状态机、同步冲突、签名、更新判断等业务规则；直接访问 Node 或 Electron 专有 API |
| 适配层边界 | 每个平台实现同一组端口：文件系统、网络/代理、媒体播放器、后台任务、通知、系统权限、投屏、窗口管理、更新安装、系统媒体控制、安全存储 | 把 Electron IPC/preload 当作接口规范；在适配层之外暴露 IPC 通道名、事件对象或本地路径细节 |
| 数据边界 | 统一模型、稳定字符串 ID、显式 schema 版本、可序列化、向后兼容读取 | 页面自行拼装/改写持久化对象；无版本地改变字段语义；在日志/同步明文里放凭据、Cookie、签名媒体地址 |
| 响应边界 | 统一成功/失败信封、稳定错误码、可取消、事件订阅返回退订函数 | 用异常文本代替错误码；把内部堆栈、带签名 URL 直接展示给用户 |

### 2.3 服务契约（AppServices v1，S3 起增量落地）

- **分组**：`catalog`（分类/榜单/详情/分集）、`search`、`playback`（在线准备/取源/进度/兼容播放）、`downloads`（任务、队列、删除、合并、NAS 导出）、`library`（本机剧库、收藏、观看记录、日历）、`account`（登录/登出/状态/官方记录）、`settings`、`update`、`sync`（P10）、`diagnostics`、`system`（窗口、托盘、外链、文件夹等平台能力）。
- **方法形态**：`invoke(method, payload, { signal, requestId })` 或按域导出的具名函数；返回统一信封（6.56 已实现服务契约 `src/platform/contracts/services.mjs` 与 `src/services/app-services.mjs`：11 个服务域 31 个方法、12 个事件订阅器；**未接入旧界面**）：
  - 成功：`{ ok: true, data }`
  - 失败：`{ ok: false, error: { code, message, retryable, details?, source? } }`；`message` 是脱敏后的用户文案，不透传上游异常。
  - 取消：`{ ok: false, error: { code: 'CANCELLED', message: '操作已取消', retryable: false } }`，不得按普通失败弹错。适配器把现有取消错误码统一映射；`AbortSignal` 不跨 IPC 序列化，以 `requestId` 映射已有取消能力。已执行的主进程副作用不能被 UI 取消承诺撤销。
- **事件**：`subscribe(event, handler) => unsubscribe`；事件使用稳定名称与纯数据载荷（`downloads.progress`、`playback.state`、`account.updated` 等），不传递 Electron 事件对象或 DOM 事件；卸载/切换请求须退订并忽略晚到事件。
- **平台能力差异**：通过能力查询表达（如 `capabilities.downloads.background`、`capabilities.playback.compatTranscode`、`capabilities.systemMediaControls`），UI 按能力呈现/禁用功能，不按 `navigator.userAgent` 或 `process.platform` 猜；`sync` 在 P10 前只能报告不可用，不返回假成功。6.56 的 `sync.status` 固定返回 `{ available: false, protocol: '1.0', reason: 'P10_NOT_WIRED' }`。
- **Electron 适配**：`src/platform/electron/`（6.56 已实现 `electron-bridge.mjs` + `mapping.mjs` + `index.mjs`），把现有 `window.electronAPI` 的返回值/异常/事件映射到 v1 信封；主进程既有 IPC 通道保持原样。31 个方法中 27 个映射真实 `electronAPI`（25 个不同方法），4 个无对应实现（`library.favorite`、`library.follow`、`sync.status`、`system.capabilities`）明确返回 `UNSUPPORTED`/占位而**非静默失败**；`catalog.home` 与 `catalog.browse` 共用 `browseList`，`downloads.remove` 仅映射 `deleteTask`，`system.openFolder` 在缺少 `openFolder` 时回退 `showInFolder`，`system.openExternal` 仅允许 http/https。只有 `src/main.jsx` 可作为 composition root 导入具体适配器并注入服务；`App.jsx` 是普通组件，无桥访问或适配器导入特权。纯契约与 Electron 实现分离，不互相重导出泄漏。**6.56 尚未修改 `src/main.jsx`/`App.jsx` 接入。**

### 2.3.1 6.56 共享核心模块（`src/core/`）

| 模块 | 内容 |
| --- | --- |
| `result.mjs` | 错误码表（`ERROR_CODES`）、`ok`/`fail`/`cancelled`/`toFailure` 与错误脱敏映射 |
| `version.mjs` | 产品版本与 core/sync 协议版本（1.0）、一致性版本、支持主版本 |
| `models.mjs` | 稳定实体 ID 与剧集/分集/来源/剧库/进度/观看/下载/设置/设备规范化 |
| `library.mjs` | 收藏/追剧/管理/墓碑规则 |
| `playback.mjs` | 播放状态机/effects、下一集选择、续播位置计算 |
| `downloads.mjs` | 下载状态机、重试/退避与确定性抖动、并发槽位、任务校验 |
| `settings.mjs` | 默认设置、可同步/设备本地键分类、补丁校验与应用、迁移 |
| `search.mjs` | 关键词规范化、去重、排序、分页合并 |
| `update-policy.mjs` | 纯 JS 版本解析/比较与更新可用性判断 |
| `logging.mjs` | 敏感键/文本脱敏与 URL 清理 |
| `capabilities.mjs` | 能力域/键、默认能力与查询包装 |
| `sync/` | 同步协议、冲突解决、客户端引擎（见 4 节与第 11 节） |

### 2.4 平台适配器职责

| 端口 | 职责 | 现状（Windows Electron） | 后续平台要求 |
| --- | --- | --- | --- |
| `FileSystem` | 下载目录、原子写入、路径校验、打开文件夹、NAS 挂载目录 | Node `fs` + 目录身份/链接校验 | Android SAF/MediaStore；iOS 应用沙盒与文件 App 共享；TV 受平台存储限制；Web 无本地文件系统，改用服务端/NAS；Docker 使用卷 |
| `Network/Proxy` | HTTP(S) 传输、代理配置、凭据注入、超时/取消 | axios + Electron 会话代理；仅 HTTP/HTTPS | Electron 复用；Android/iOS 使用系统网络栈与网络配置；Web 由浏览器/服务端处理（不暴露代理密码）；Docker 服务端代理配置 |
| `MediaPlayer` | 播放、缓冲、切集、后台/画中画、系统媒体会话 | Chromium `<video>` + 兼容转码 + 自定义协议 + FFmpeg | Android Media3/ExoPlayer + MediaSession；iOS/tvOS AVPlayer；HarmonyOS AVPlayer/Media Kit；Web HTML5/MSE/HLS；AAOS 按政策；Docker 仅服务端媒体处理（不负责界面播放） |
| `BackgroundTasks` | 下载队列、转码/合并、恢复、完成通知 | 主进程常驻 + 队列持久化 | Android 前台服务/WorkManager；iOS URLSession 后台传输（受系统限制）；Web 无可靠长任务（仅服务端任务）；Docker 常驻服务；TV 视平台限制 |
| `Notifications` | 下载完成、更新、追剧提醒 | Electron Notification + 托盘 | Android 通知渠道（13+ 需运行时权限）；iOS 通知授权；TV 平台通知能力有限；Web Notification API + Push（需授权） |
| `Permissions` | 存储、通知、网络、麦克风（目前无）等运行时权限 | 桌面文件对话框/路径权限 | Android 运行时权限与分区存储；iOS 隐私声明与授权；HarmonyOS/AAOS 按系统权限模型 |
| `Casting` | DLNA 设备发现与控制 | SSDP/DLNA（`casting.js`） | 桌面保留；移动端按平台能力评估；Web 受浏览器局域网发现限制；TV 作为接收端而非发送端 |
| `Window` | 主窗口、置顶、全屏、小窗/画中画、窗口记忆 | Electron BrowserWindow/BaseWindow | 移动/TV/车载无传统窗口；由各自生命周期/焦点系统替代 |
| `Updater` | 检查、下载、校验、安装、重启 | GitHub Release + Windows x64 NSIS 受控更新 | 各平台应用商店/分发渠道或自更新；Linux 包管理器/AppImage；Web 自动版本切换；Docker 镜像升级；不得跨平台套用 NSIS 逻辑 |
| `SystemMediaControls` | 锁屏/通知栏/控制中心/遥控器媒体键、正在播放信息 | 桌面尚以播放器内部控件为主，需评估接入 | Android MediaSession、iOS MPNowPlayingInfoCenter/远程控制、TV 媒体键、Web Media Session API |
| `SecureStore` | 账号 Cookie/令牌、同步令牌、代理密码 | Electron `safeStorage`（拒绝明文后端） | Android Keystore/加密存储；iOS Keychain；HarmonyOS 安全存储；Web 服务端会话/HttpOnly Cookie；TV/AAOS 系统密钥库 |

## 3. 共享核心数据模型

### 3.1 实体（规范字段，实现可增不可任意改语义）

| 实体 | 关键字段（示意） | 说明 |
| --- | --- | --- |
| `Series` | `seriesId`(string)、`title`、`coverUrl`、`summary`、`totalEpisodes`、`sourceIds`、`updatedAt` | 剧集身份以字符串保存，避免大整数精度问题（仓库已有同类修复） |
| `Episode` | `seriesId`、`vid`(string)、`vidIndex`(number)、`title`、`durationSec`、`access`、`sourceId` | 分集唯一键为 `(seriesId, vid)`；顺序以 `vidIndex` 为准 |
| `SourceDescriptor` | `id`、`kind`(`official-web`/`app`/`custom`/…)、`enabled`、`capabilities`、`priority` | 来源管理规则与访问权限边界由 core 解释；不把抓取实现放进 UI |
| `PlaybackProgress` | `seriesId`、`vid`、`vidIndex`、`positionSec`、`durationSec`、`completed`、`intent`、`resetGeneration`、`updatedAt`、`updatedBy` | `intent` 为自动采样/主动拖动/显式重置；`explicit` 可兼容旧草案，但布尔值不足以区分操作，详见 4.3；与官方账号进度分开存储来源 |
| `WatchHistoryEntry` | `seriesId`、`lastVid`、`lastVidIndex`、`lastPlayedAt`、`progress`、`source` | 本机记录与官方账号记录不混为同一实体，来源字段可区分 |
| `LibraryItem` | `seriesId`、`favorite`、`followed`、`managed`、`tombstone`、`updatedAt` | 收藏/追剧/剧集管理共用稳定收藏键；删除写墓碑 |
| `DownloadTask` | `id`、`seriesId`、`episodeVid`、`vidIndex`、`title`、`quality`、`status`、`progress`、`bytes`、`errorCode`、`destination`、`attempts`、`createdAt`、`updatedAt`、`tombstone` | 与现有任务字段兼容；`destination` 为平台不透明描述（本地路径、SAF URI、NAS 路径等），UI 不解析 |
| `UserSettings` | `schemaVersion`、`locale`、`theme`、`playback`、`quality`、`downloads`、`metadata`、`notifications`、`deviceLocal` | 区分**可同步设置**与**设备本地设置**（窗口位置、代理、下载目录、GPU 安全模式、托盘关闭行为、缩放等不同步） |
| `DeviceInfo` | `deviceId`、`platform`、`osVersion`、`appVersion`、`buildNumber`、`lastSeenAt`、`name` | 安装级随机 ID，与官方账号设备标识、服务端撤销标识分离；安全存储不可用时不得每次启动静默换 ID，详见 4.4 |
| `SyncChange` | `opId`、`entity`、`entityId`、`fields`、`dataVersion`、`updatedAt`、`deviceId`、`tombstone` | 增量同步最小单元，见第 4 节 |
| `AccountSession` | 仅平台安全存储保存的 Cookie/令牌；core 只处理脱敏状态 `{status, userIdMasked, expiresAt}` | 凭据不得进入同步载荷、日志或 renderer 明文 |

### 3.2 规则归属

- **来源管理**：来源优先级、启用/禁用、访问边界、降级/升档顺序在 core；网络实现与签名细节由各平台适配器提供（协议规范见 `docs/independent-client-audit-2026-11-25.md` 与现有 `src/native` 模块）。
- **播放状态**：准备中/可取流/播放中/暂停/缓冲/重试/结束/失败/取消、续播位置、连播与自动下一集判定由 core 状态机定义；播放器只上报事件并执行指令。
- **收藏/追剧**：同一 `LibraryItem` 规则；追更提醒与“已看/未看”计算不依赖本地数据库实现。
- **下载任务协议**：状态枚举、重试/退避、并发槽、取消确认、文件归属校验、完成条件、清理策略由 core 定义；文件写入/校验工具（FFmpeg 等）由平台提供。
- **设置**：白名单键、类型校验、迁移函数、默认值、可同步/设备本地分类在 core；`Settings` 页面只渲染表单并调用 `settings.update`。
- **搜索**：跨来源合并、去重、排序、补搜与分页规则在 core；传输与解析在适配器。
- **更新**：版本比较、渠道、平台适用性判定、兼容协议判定在 core；下载/安装由平台更新器完成。
- **账号与同步**：账号状态机、官方账号能力边界与 HongGuo Sync 的登录/设备/令牌模型分开定义；同步冲突规则在 core，网络与持久化在平台层。
- **错误与日志**：统一错误码表与用户文案键在 core；日志字段白名单与脱敏规则在 core，平台只负责输出目标（文件/控制台/系统日志/诊断导出）。

## 4. HongGuo Sync 协议（v1 参考实现已落地，未接入客户端）

6.56 已按本节约束落地 JS 参考实现：协议/冲突/客户端引擎在 `src/core/sync/`，单命名空间单用户服务端在 `server/sync/index.mjs`，跨语言夹具在 `conformance/sync/`（仅 JS 参考实现消费，原生端未验证）；43 项核心测试与 17 项真实 HTTP e2e 通过。**未接入任何客户端界面，无 TLS/限流/多用户隔离，尚不可用。** 实现口径：墓碑 180 天且全部未撤销设备 `ackCursor >= 墓碑 dataVersion` 才回收，`activeWindowMs` 仅保留配置、不静默移除设备；`since < compactionFloor` 返回 409 `CURSOR_EXPIRED` 并要求快照重基，快照缺失且 `baseVersion>0` 的待推操作丢弃（防删除复活），`baseVersion=0` 新建保留；`watch` 按代际并集/清除代际，进度 `resetGeneration` 下 `reset > seek > sample`、同代际 completed 优先、整记录覆盖；设置仅白名单字段；设备仅本人可写；download 仅 owner 且剥离敏感字段；令牌随机仅返回一次且只存 SHA-256，`setupKey` 恒定时间比较。下面保留协议约束正文。

### 4.1 范围

- **同步**：收藏、追剧清单、观看历史、当前播放进度、用户设置（仅可同步字段）、设备信息、已观看集数、剧集管理数据。
- **不同步**：下载的视频/字幕/封面等媒体文件本体；默认只同步下载任务元数据与必要状态（供其他设备显示“已在某设备下载/完成”，不宣称文件已存在于本机）。
- **独立于官方账号**：红果官方账号登录、官方观看记录读取/上传继续按平台授权边界工作；HongGuo Sync 是用户自有资料同步，两者不互相冒充，不把官方 Cookie 当同步凭据上传到自建服务。

### 4.2 记录信封与版本

```json
{
  "protocolVersion": "1.0",
  "opId": "uuid",
  "entity": "playbackProgress",
  "entityId": "series:<seriesId>:episode:<vid>",
  "fields": { "vid": "...", "vidIndex": 3, "positionSec": 123.4, "intent": "sample", "resetGeneration": 0 },
  "baseVersion": 41,
  "dataVersion": 42,
  "updatedAt": 1790000000000,
  "deviceId": "uuid",
  "tombstone": false
}
```

- `protocolVersion`：同步协议独立主/次版本，不由产品版本推算；请求头/握手也必须声明。
- `deviceId`：安装级 UUID，首次注册时保存于平台安全存储；不得复用官方账号的 `device_id`/`iid`/`cdid`。服务端设备撤销记录使用独立 ID，不能仅凭可改写的展示名授权。
- `baseVersion`：客户端编辑所基于的实体版本；离线操作保留原基线。`dataVersion` 是服务端接受操作后为该用户命名空间分配的单调递增版本/游标，客户端推送不预占该值。实体版本与拉取游标均由服务端返回，不能用墙上时钟代替因果顺序。
- `updatedAt`：客户端毫秒时间，仅供并发同层操作排序；服务端保存一次规范化时间和接收时间。异常阈值、兜底方式和 `(规范化时间, deviceId, opId)` 总排序须版本化并写入夹具，重放不能重新取当前接收时间改写胜者。
- `opId`：按用户命名空间去重的幂等键；重复操作返回首次处理结果。变更与游标须原子提交，单次推送的部分失败明确逐操作回执。
- `tombstone`：至少保留 180 天，**且**全部仍有效的活跃设备确认游标越过删除版本后才可回收；180 天从服务端删除确认时间计。活跃窗口、设备退役与最早有效游标由协议配置明确，不得凭最后在线时间静默移除设备来提前回收。过期/退役设备回来必须先取全量快照并重基离线队列，不能先推送旧数据；显式重新添加必须基于不早于删除版本的基线，旧离线修改不能复活记录。

### 4.3 冲突规则（确定性，无静默丢数据）

| 数据 | 合并规则 |
| --- | --- |
| 收藏/追剧/剧集管理 | 逐字段比较基线/因果版本；并发普通更新按规范化 `(updatedAt, deviceId, opId)` 总排序。墓碑胜过所有基于删除前版本的离线更新；只有明确“重新添加”且已观察删除版本才允许恢复。单实体多字段不能整行 LWW 丢掉另一字段 |
| 观看历史/已观看集数 | 以 `(seriesId, vid)` 及清除代际合并集合；已看标记在同代际取并集。显式“清除/标记未看”写新代际墓碑，删除前的离线“已看”不复活；之后重新观看是新操作，不复用旧墓碑 |
| 当前播放进度 | 每集进度键为 `(seriesId, vid)`；当前续播集指针为独立的剧级实体，不以“最大集号”推导。顺序：先验证基线/重置代际 → 较新显式 reset 的新代际覆盖旧代际全部自动进度（包括 completed）→ 同代际因果后继优先 → 并发 seek/reset 意图优先于自动 sample → 同代际并发 sample 才用 completed 优先，再按规范化总排序决胜。`explicit=true` 不能无限期压制后来观看，重播/拖动需写明确 intent；过期旧代际即使客户端时间较大也不能覆盖 |
| 用户设置 | 白名单内逐字段按版本及并发总排序合并；设备本地字段（代理、下载根目录、窗口、托盘、GPU 安全模式、缩放、`close_to_tray` 等）不进入同步 |
| 设备信息 | 认证后每设备只更新自己的记录；服务端维护可信 lastSeenAt，展示名/客户端时间不能授权或覆盖其他设备 |
| 下载任务元数据 | 键包含所有者设备 ID 与任务 ID；同步任务标识、所属剧/集、状态摘要与完成设备，不同步目标路径、文件字节/签名地址及高频临时进度。只有任务所有设备可声明实际结果，远端摘要不能伪造本机文件存在 |

### 4.4 离线、重试与安全

- 所有写操作先以事务落本地存储和待同步队列（离线可用），恢复网络后先校验游标有效性，再按版本增量拉取/重基/推送；确认回执落盘后才移除队列，不用无限反馈的“合并后再上传同一远端变更”。
- 失败重试：指数退避 + 抖动 + 最大间隔；区分可重试（网络/5xx/限流）与不可重试（认证失效/协议不兼容/校验失败）；用户可手动立即重试。
- 断网恢复：保留队列与游标；重复推送依靠 `opId` 幂等；过期游标先快照，再保留/重基未确认意图，不能将旧快照覆盖本地队列。账户切换时按用户分区队列与游标，禁止串号推送。
- 凭据：同步令牌与账号会话存入 `SecureStore`；HTTPS/TLS；不放入 URL、日志、诊断、同步载荷；服务端设备/令牌可撤销、轮换，撤销后停止后台请求并保留只读本地资料。
- **设备安全存储失败策略**：拒绝 `basic_text` 和其他明文回退；令牌/官方 Cookie/代理密码仅会话内存保留并提示重新登录，不入 `localStorage`。安装级设备 ID 若无安全存储，则本次 Sync 不注册、不上传（本地业务仍可用），不得每启自动生成新的云设备。重装/备份恢复/克隆资料时重新注册令牌与设备身份，密文不可跨设备复制冒充原设备。Web 由服务端会话绑定 HttpOnly/Secure/SameSite Cookie，并配套 CSRF 防护；Docker/NAS 的无系统密钥库场景使用部署者提供的受控密钥/secret，不把密钥和密文同卷默认公开保存。
- 旧版本兼容：协议主/次版本独立；服务端保证当前主版本 N 与上一主版本 N-1，**同主版本次版本只做可忽略的加法**，协商能力且保留未知字段；必填变化/字段语义变化走主版本升级。最低支持主版本、支持期限、迁移截止时间写入握手与矩阵；窗口外或未知主版本明确错误并停止同步，不破坏本地数据。旧桌面无同步功能时维持本地运行，不向同步服务写入。
- 数据迁移：`data.json`/`localStorage` 通过版本化迁移进入统一模型；schema、核心协议、同步协议、产品版本分别管理。S3 仅定义映射，不主动给现有文件加 schema/Sync 字段；实际迁移另设批准门，原子写入、幂等/缺省测试、保留原文件及 `.bak`，失败只读并回退；新版写入后旧客户端无法兼容时阻止降级写入而非静默丢字段。`server` 不做依赖本机路径的迁移。

> 本节是协议规范与实现约束；6.56 参考实现见本节开头与第 11 节，但**尚未接入客户端界面，不构成可用同步功能**。已有官方账号设备 ID 与账号文件 schemaVersion 不等于 Sync 身份或本地业务顶层 schema，不得在发行说明中写成 Sync 已上线。

### 4.5 无循环阶段依赖与验证门

P3–P9 先实现本地业务、能力查询和 Sync 契约预留，不以未来 P10 的在线同步作为各平台首版本退出前置条件；同步栏明确写未实现。P8 建立 Web 所需服务 API，P9 建立私有部署基础，P10 再基于可用客户端/服务完成同步引擎与多设备验收，接入后逐平台补同步验收并更新矩阵。提前原型不构成正式同步发布。

P10 至少覆盖：两设备离线新增/删除后重连；180 天与活跃游标双条件回收；过期游标+未确认队列；reset 对 completed/旧 sample；跨集续播指针；相同时间/乱序/重复/时钟异常；账户切换、令牌撤销、安全存储不可用；N/N-1 与未知字段；迁移失败/回滚。确定性比较、基线和代际字段须固化在版本规范及跨语言夹具（`conformance/sync/`）；6.56 的 JS 参考实现与测试覆盖上述核心规则，但原生端尚未消费夹具，真实多设备/安全存储/部署环境未验证。

## 5. 技术选型评估

技术选型按平台分别决定，不预设所有平台使用同一种 UI 框架。共享的是业务规则、数据协议、错误码、设计令牌与验收矩阵。

| 候选 | 优势 | 局限/风险 | 适用判断 |
| --- | --- | --- | --- |
| Electron + React（现有） | 现有 Windows 代码、测试、媒体管线最完整；Node/FFmpeg 可用；Web 技术栈成熟 | 包体大、内存高；不能上架 iOS/Android TV（非 Web 环境）；安全面大；各平台系统集成需适配 | **桌面 Windows/Linux/macOS 继续使用**，不改为其他框架 |
| React Native | 原生组件/JS 规则与 React 团队经验相近，可共享部分纯 JS | 组件不是 DOM，不能原样复用现有 React 页面；媒体/下载/后台/焦点能力依赖原生模块，TV/车载生态与包体需验证 | Android/iOS 的备选；HarmonyOS 社区适配可评估但不视为官方同等支持；以真实媒体原型和一致性夹具决策 |
| Flutter | 自绘 UI 一致、开发效率高，官方有多平台工具链 | 与 React/JS 不直接复用；媒体/后台/TV/鸿蒙依赖插件或适配层，官方框架支持不能代替本产品验收 | 移动/TV/HarmonyOS 社区适配的备选，不替代桌面 Electron；不在原型验证前定案 |
| Kotlin + Android 原生（Compose/Views + Media3） | Android 手机/平板/折叠屏/Android TV/Google TV/Fire TV/Android Automotive 的平台能力最完整；Media3、前台服务、MediaSession、SAF、TV 焦点、车机模板均有官方支持 | 与 JS/Apple 代码不共享 UI；业务规则需另写一份并做一致性测试；AAOS 受政策限制 | **Android 手机/平板/折叠屏与 Android TV 系的首选候选**（P3/P5 先做原型与一致性验证）；AAOS 仅按允许类别评估 |
| Swift + SwiftUI/UIKit（iOS/iPadOS/tvOS） | 平台集成、AVPlayer、后台音频、Keychain、App Store 分发、tvOS 焦点引擎完整 | 不能复用 Node 入口或任意子进程；FFmpeg 可评估以库方式集成，但编解码/许可/包体/审核须单独验证，不等同现有桌面管线可移植；离线 HLS 受格式授权与系统调度限制 | **iOS/iPadOS/tvOS 首选候选，非定案**（P4/P5）；后台音频会话/声明与视频 PiP 分别验收 |
| HarmonyOS 原生（ArkTS/ArkUI） | NEXT 原生生态与系统媒体/存储/通知集成直接 | 工具链、设备覆盖、API 和分发需实测；不是唯一可能路径，React Native/Flutter 社区适配亦可比较但维护风险更高 | **NEXT 首选评估候选，非定案**（P6）；旧版 Android 兼容路径独立验证，不把 APK 或社区工具链能力冒充产品支持 |
| Web/PWA（React + Vite + 浏览器 API） | 与现有 React 代码和设计令牌相近；跨浏览器可达；与服务端共用模型 | 浏览器不支持 Node/FFmpeg；后台/本地文件/自动更新受限；需服务端与 CORS/认证设计；Safari/移动浏览器能力差异 | **Web/PWA 的必选方向**（P8）；PWA 只做可离线壳与有限缓存，不承诺桌面级下载/解码 |
| Docker/服务端（Node.js + 无头服务） | 可直接复用 JS 核心与协议模块；适合队列、同步、NAS 持久化；多架构镜像 | 无桌面窗口/本地 GPU 播放；需要权限、认证、日志、备份与运维；内容源在服务器上的访问与合规边界需确认 | **P9 的首选方向**；不与桌面应用共用 Electron 入口 |

**决策门**：每个平台进入“开发中”前必须提交小型技术验证（播放真实分集、下载/后台、系统媒体控制、数据迁移、离线同步中的关键项），并记录结果；未通过验证不得因为“框架流行”直接投入完整开发。桌面 Electron 已由现有 Windows 发行验证，不需要重选。

## 6. 平台实现路径与适配差异

| 平台 | 实现路径（候选） | 关键适配与限制 |
| --- | --- | --- |
| Windows 10/11 x64 | Electron + React（现状） | 保持 NSIS、数据、更新与 6.53 行为；仅做增量服务化与 S3；不得破坏现有功能 |
| Linux Ubuntu/Debian/Fedora/Arch | Electron + React（同一桌面代码） | AppImage/deb/rpm/Flatpak 分发与更新策略不同；Wayland/X11、托盘、字体、FFmpeg 许可与源码归档、libsecret 密钥环需逐项验证；`safeStorage` 拒绝 `basic_text` 的行为保持 |
| macOS Intel/Apple Silicon | Electron + React | 需 Developer ID 签名、公证、hardened runtime、Keychain、双架构 FFmpeg 与 DMG/更新链路；当前仅历史资产，P2 重新评估签名/分发成本后再承诺 |
| Android 手机/平板/折叠屏 | Kotlin + Compose + Media3（首选候选；P3 原型验证后定） | 触屏、横竖屏、折叠态配置变化、分屏、后台播放前台服务+MediaSession、通知权限、SAF/MediaStore、下载队列、账号与 HongGuo Sync；不能直接运行现有 preload/IPC |
| iPhone/iPad | Swift + SwiftUI + AVPlayer（首选候选） | 不可沿用 Node 入口/任意子进程；FFmpeg 库集成可评估但不是现成移植方案。后台音频需会话与声明，视频 PiP 另验；离线 HLS 受格式、许可与系统调度限制，不能下载时提供在线播放/本地记录，P10 后才启用 Sync，并写入矩阵 |
| Android TV / Google TV / Fire TV | Kotlin + TV 专用界面（首选候选） | 10 英尺布局、D-pad/确认键、焦点导航与记忆、独立首页、播放与选集、账号同步；Fire TV 走 Amazon 渠道、Google TV 走 Play 审核；不能放大手机 UI |
| Apple TV | Swift + SwiftUI/tvOS 焦点引擎 + AVPlayer | 遥控器焦点、顶栏/内容架、账号与同步；无本地下载要求；App Store 审核与地区可用性 |
| HarmonyOS | 旧版 Android 兼容设备评估复用 Android 路径；HarmonyOS NEXT 评估 ArkTS/ArkUI 原生 | 先确认目标设备系统版本、开发者签名/上架、媒体与后台能力；若 NEXT 能力缺口无法满足，明确限制并提供替代（如在线播放+同步/Web），不伪装支持 |
| Android Automotive OS | 驻车视频候选或合规媒体控制（按 OEM/类别/审核定） | 不笼统禁止全部车载视频：允许类别内评估驻车播放；UX 限制激活时暂停音视频，媒体键不能恢复，行驶/驻车切换实测。视频路径与音频模板分别评估，不用侧载绕过；不满足则延后并记录替代 |
| Web 浏览器 / PWA | React + Vite Web 入口 + 服务端 API | 浏览器端浏览、搜索、账号、同步；播放按浏览器编解码（H.264/AAC、HLS via MSE/hls.js、Safari 原生 HLS）；无本地 FFmpeg/文件系统；下载由服务端/NAS 执行；PWA 离线壳与有限缓存，不承诺后台长任务 |
| Docker / NAS 私有部署 | Node.js 无头服务 + Web UI + 卷持久化 | 一键 compose、配置/日志/健康检查、非 root、权限与认证、多架构构建；NAS 数据卷持久化与备份；下载/转码/合并运行在服务端；现有桌面“下载到已挂载 NAS”不是 NAS 服务产品 |

## 7. 统一版本、协议与更新

- **产品版本**：统一采用 `MAJOR.MINOR.PATCH`（例如 `7.0.0`，对外可称 HongGuo 7.0.0）；各平台可带独立 `platformBuild`（构建号/提交号）并在发行清单中展示，但业务协议版本单独声明。
- **业务协议版本**：客户端声明 `coreProtocol` 与 `syncProtocol` 支持范围；N/N-1 明确指当前与上一**主版本**，同主版本次版本仅兼容加法，未知可选字段保留/忽略而不整对象覆盖；破坏性变更升级主版本。握手返回最低/最高支持版本、能力与迁移期限，窗口外停止相关网络写入而保留本地业务；各平台发行节奏不同也须登记差距。
- **Windows 先行**：Windows 发布新版本后，Linux、macOS、Android、iOS、TV、Web/NAS 服务端按路线图跟进对应能力或协议兼容；平台发行节奏可以不同，但需在支持矩阵记录协议版本与差距。
- **更新机制**：统一更新公告/版本说明来源；各平台更新实现不同（NSIS、应用商店、DMG/zip、APK/AAB、App Store、镜像升级、Web 部署），不得把 Windows 的下载/安装器逻辑当作通用更新器；未签名/审核限制在发行说明如实标注。
- **发布门槛**：平台只有在矩阵达到“完整验收”并完成该平台真实设备/商店/分发验证后才能标为“正式支持”；“可构建/可安装/基础功能通过”不是正式支持。

## 8. S3 起的新代码边界（与升级计划配套）

从 S3（Windows 全页面重构）开始，所有新建和改造的页面/组件必须满足 [modern-cinema-upgrade-plan.md](modern-cinema-upgrade-plan.md) 的硬规则：

1. 业务规则不写死在 Electron UI 中，放纯模型/服务层。
2. 组件不依赖 Node.js 内置模块、`process`、`Buffer`。
3. 组件不直接访问 Electron API、`window.electronAPI` 或 IPC 通道名；仅 Electron 适配层可以。
4. 页面只依赖 `AppServices` 契约与共享模型；适配器由应用入口注入。
5. 数据模型、错误信封、Design Token、接口命名统一；新增字段向后兼容并带迁移策略。
6. 既有违规文件由 `scripts/platform-boundary-baseline.json` 冻结 SHA-256 与违规列表，仅字节未改的旧文件可暂留；任何新建/改造文件必须零违规，不能以全仓净减少、改名、搬到 helper 或别名调用抵消。`scripts/check-platform-boundaries.cjs` 扫描 `src` 中非 native/store/测试的前端源码（含 `src/ui`、`pages`、`helpers`、`core`、`services`）并追踪本地间接依赖；core/services 禁导具体平台实现，纯契约目录仍检查桥/Node。守卫状态与命令见升级计划第 14 节；这是静态门禁，业务归属、Token、可访问性和真实行为仍须评审/专项测试。

## 9. 风险与未决事项

| 风险/未决项 | 影响平台 | 应对 |
| --- | --- | --- |
| 内容源授权、登录与平台审核 | iOS、Android、TV、Web、Docker | 只使用官方公开接口与用户自有账号能力；不绕过访问控制；审核不通过时明确限制并提供合规替代，不伪造支持 |
| iOS 不可复用 Node/任意子进程且下载受系统限制 | iPhone/iPad | P4 前验证 AVPlayer/离线 HLS；FFmpeg 库集成另评估许可/包体/审核。失败时先提供在线播放与本地资料，P10 之后才启用同步，限制写入矩阵 |
| ByteVC2 / 特殊编码 | 所有平台 | 维持当前“仅 ByteVC2 分集不支持”的结论；除非平台解码器或授权方案验证通过，不宣称支持 |
| Android Automotive 政策类别限制 | Android Automotive OS | P7 先做政策/类别评估；不允许视频类则不发布播放器，改合规媒体控制或延后并记录原因 |
| HarmonyOS 版本分裂与工具链 | HarmonyOS | 先区分 Android 兼容版与 NEXT；以实机/工具链验证为准；不把 APK 当 NEXT 支持 |
| macOS 签名、公证与持续维护成本 | macOS Intel/Apple Silicon | P2 决策门评估 Developer ID 与双架构回归成本；不满足则不宣称正式支持 |
| Linux 发行版碎片化、Wayland/密钥环/FFmpeg 许可 | Linux | 以 Ubuntu 为 P1 首发验证，逐发行版登记；使用系统密钥环，拒绝明文回退；随包遵守 FFmpeg GPL 源码义务 |
| Electron 与 Windows 10 生命周期 | Windows 10 | 进入新主版本前核对 Electron/Chromium 对 Win10 的支持；必要时为 Win10 固定兼容分支并在矩阵说明 |
| 原生平台重复实现核心规则产生偏差 | Android/iOS/TV/鸿蒙 | 规范 + JSON 一致性夹具 + 契约测试；关键规则变更必须同步夹具与各端测试 |
| 上游接口/播放画像变化 | 全部 | 沿用现有诊断与单变量排查纪律；协议版本化，平台差异不影响核心错误分类 |
| 大模块拆分引入回归 | Windows/桌面 | 服务化只包现有 IPC，不先改主进程契约；每次抽离补特征测试与真实回归，按 S3 阶段推进 |

## 10. 6.56 Wave 1 实现快照（2026-12-30 更新；Windows 已发布 / 跨平台为预发布候选 / 未接入旧界面 / 未真机）

| 模块 | 位置 | 当前实现 | 验证与限制 |
| --- | --- | --- | --- |
| 共享核心 | `src/core/**`（纯 ESM） | 模型/ID、错误信封、播放与下载状态机、剧库规则、设置白名单与迁移、搜索合并、更新判断、日志脱敏、能力描述 | 84 项核心测试；纯 JS 无 Node/浏览器全局；`sync/**` 单列 |
| 服务契约与 Electron 适配 | `src/platform/contracts/**`、`src/platform/electron/**`、`src/services/**` | 11 域 31 方法/12 事件；Electron 桥把旧 `electronAPI` 返回值/错误/取消/事件统一为信封；4 个无对应方法明确不可用 | 40 项测试；未改 `main.js`/`preload.js`/现有界面；S3 迁移时再接入 |
| Sync | `src/core/sync/**`、`server/sync/**`、`conformance/sync/**` | 协议校验、确定性冲突、客户端离线队列/重基、单用户单命名空间服务端（`/health`、`/register`、`/push`、`/pull`、`/snapshot`、`/heartbeat`、`/devices`、`/devices/revoke`） | 43 核心 + 17 e2e 测试；无 TLS/限流/多用户；原生端未消费夹具；未接界面 |
| 无头服务端 | `server/**`、`Dockerfile`、`docker-compose.yml`、`.dockerignore` | Node 22 `node:http`；`/api/health`、内容/播放 API 包装（上游搜索本机 HTTP 444 → 502 信封）、静态托管与 CSP/安全头、`/api/sync*` 挂载、单行日志脱敏 | 28 项测试；CI `52548201661` 构建 `hongguo-server:ci` 并验证容器 `/api/health`；无服务端下载/转码、未推送镜像仓库 |
| Web / PWA | `web/**`（React 19 + Vite 8 独立配置）、`scripts/check-web-acceptance.mjs` | 8 视图、hash 路由、本地资料库/进度/设置、响应式布局与主题、PWA manifest/SW/图标、原生 mp4/HLS 判定 | 70 单元 + 49 项构建/PWA/静态检查；CI 无头 Chromium 真实 MP4 解码、播放推进与进度落盘；未接 Sync、无本地下载、未真实浏览器矩阵/真实上游内容 |
| 原生工程 | `clients/android/**`、`clients/apple/**`、`clients/harmony/**`、`scripts/check-android-build.cjs`、`scripts/check-native-apple-harmony.cjs` | Android 手机播放页用 MediaController 连接 PlaybackService，并支持本机进度续播/后台采样；Android `:core/:app/:tv/:automotive` 可构建 debug APK；Apple `HongGuoCore` + iOS/tvOS 与 HarmonyOS NEXT ArkTS/ArkUI 为源码 | Android `:core:test` 21/21 + `:app:testDebugUnitTest` 6/6 + 3 debug APK aapt2 核验（**未 adb 安装/未实机/无真实上游播放/未 release 签名**）；Apple/Harmony 22 项静态契约门禁 + 34 XCTest 用例，**未编译未上架**；automotive 无播放器 |
| 桌面构建扩展 | `package.json`（`build:linux` 等）、`.github/workflows/platform-artifacts.yml`、`docs/linux-desktop-build.md` | Linux AppImage/deb x64 配置（不内置 FFmpeg）；macOS 手动未签名打包工作流开关；Web/Docker/Linux CI job | CI `52548201661` 全绿：产出 AppImage/deb 并安装 deb、启动「红果短剧」主窗口（Xvfb）；macOS 仅静态配置检查，未签名/未打包；Linux/Web/Docker/Android 工件以 `v6.56-beta.2` 预发布，**非正式支持** |

边界：上述源码均未改变 Windows 桌面运行逻辑、数据格式与更新链路；`docs/platform-support-matrix.md` 为各平台阶段单一来源。第 2.4 节端口表是目标分工，各平台适配器实现状态以矩阵与 `clients/README.md` 为准。

## 11. 参考

- [平台路线图](platform-roadmap.md)
- [平台支持矩阵](platform-support-matrix.md)
- [S3 现代影院升级计划](modern-cinema-upgrade-plan.md)
- [平台可行性与支持范围](platform-assessment.md)（历史可行性评估，状态以支持矩阵为准）
- [平台发行记录](release-platforms.md)（历史发行回执）
- [独立客户端审计与修复记录](independent-client-audit-2026-11-25.md)
- [Android 游客播放研究与桌面端差异](android-guest-playback-assessment.md)
- [下载到 NAS](nas-download.md)
- [RED CINEMA UI/UX 改造报告](ui-ux-red-cinema-6.30.md)

### 官方平台依据（由主审于 2026-12-28 核查；文档不是本产品已通过证据）

- Android 后台播放：[MediaSessionService](https://developer.android.com/media/media3/session/background-playback)；下载另见 [Media3 下载](https://developer.android.com/media/media3/exoplayer/downloading-media)，独立评估调度与权限。
- Android TV：[Compose for TV 布局](https://developer.android.com/training/tv/playback/compose/layouts) 不可原样沿用手机布局；[Leanback 已弃用](https://developer.android.com/jetpack/androidx/releases/leanback)，不作为新客户端并列首选。
- AAOS：[驻车应用](https://developer.android.com/training/cars/parked/automotive-os) 与 [车载视频](https://developer.android.com/training/cars/video)，驻车视频按类别/OEM/审核评估，UX 限制激活时暂停音视频且媒体键不得恢复。
- Apple：[媒体播放配置](https://developer.apple.com/documentation/avfoundation/configuring-your-app-for-media-playback)、[离线播放与存储](https://developer.apple.com/documentation/avfoundation/offline-playback-and-storage)、[AVAssetDownloadURLSession](https://developer.apple.com/documentation/avfoundation/avassetdownloadurlsession)：后台音频声明、PiP 与离线 HLS 分别验证。
- [React Native 原生组件](https://reactnative.dev/docs/intro-react-native-components) 非 DOM，现有 React 页面不能原样搬用；[Flutter 平台支持](https://docs.flutter.dev/reference/supported-platforms) 是框架覆盖，不是 HongGuo 验收，不在此写固定 OS 版本承诺。
