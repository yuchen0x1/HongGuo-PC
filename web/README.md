# 红果短剧 · 网页版 / PWA（`web/`）

独立于 Electron 渲染层的浏览器客户端：React 19 + 原生 CSS + Vite，只调用同源 `/api` 接口与浏览器原生能力。
不依赖 Electron、Node 内置模块、第三方路由库或 HLS 解析库。

## 命令

根 `package.json` 的 `build:web` / `dev:web` 脚本由主协调者添加；本地也可直接运行：

```bash
# 生产构建 → dist-web/（base './'，可部署在子路径）
node node_modules/vite/bin/vite.js build --config web/vite.config.mjs

# 开发服务器：http://localhost:5174（strictPort），/api 代理到 HONGGUO_API_TARGET（默认 http://127.0.0.1:8787）
node node_modules/vite/bin/vite.js --config web/vite.config.mjs
HONGGUO_API_TARGET=http://127.0.0.1:8787 node node_modules/vite/bin/vite.js --config web/vite.config.mjs

# 检查（web 单测 + Vite 构建到 .local/analysis/platform-web-check/dist + PWA/边界静态断言）
node scripts/check-platform-web.cjs

# 重新生成 PWA 图标（纯 Node：zlib + CRC 手写 PNG 编码，不依赖图像库）
node web/scripts/generate-icons.mjs
```

服务端负责托管 `dist-web`（`HONGGUO_WEB_DIR`，默认 `<repo>/dist-web`）。

## 目录

```
web/
  index.html                 入口（lang=zh-CN、viewport-fit=cover、manifest 引用、无内联脚本）
  vite.config.mjs            root=web、base='./'、build.outDir=../dist-web、dev 端口 5174、/api 代理
  public/
    manifest.webmanifest     PWA manifest（start_url './'、display standalone、icons）
    sw.js                    Service Worker：外壳缓存、导航 network-first、assets cache-first，不缓存 /api
    icons/                   192 / 512 / maskable-512 PNG（由 web/scripts/generate-icons.mjs 生成）
  src/
    main.jsx                 挂载 <App/>；首帧前应用主题；仅 import.meta.env.PROD 注册 ./sw.js
    App.jsx                  hash 路由分发、主题跟随（system/light/dark + matchMedia）、多标签页 storage 同步
    app.mjs                  浏览器端装配 createWebApp()（storage → stores → api → services）
    router.mjs               极简 hash 路由（#/、#/search?q=&page=、#/series/:id、#/watch/:sid/:vid?quality=&autoplay=1、#/library、#/settings、#/about、404）
    services.mjs             createWebServices({ api, library, settings, progress })：home/search/series/play/health + selectPlaybackSource
    platform/web/
      api-client.mjs         createApiClient({ baseUrl, fetchImpl, timeoutMs })：AppResult 信封、超时/取消/网络兜底、脱敏
      storage.mjs            createSafeStorage()：localStorage 安全封装（前缀 hongguo.web.v1.、JSON 损坏回退、配额异常捕获）
      capabilities.mjs       浏览器能力探测（原生 HLS、MP4、MSE、Service Worker、localStorage 等）
      url-safety.mjs         海报/播放地址安全判定（仅 http(s) 或同源根相对路径）
    state/
      library-store.mjs      收藏/追剧/观看历史（core models + library 规则）
      settings-store.mjs     设置（core settings 默认值/补丁/迁移/可同步投影）
      progress-store.mjs     每集播放进度与续播（progressEntityId + computeResumePosition）
    views/                   Home / Search / Series / Watch / Library / Settings / About / NotFound
    components/              外壳（Sidebar/BottomNav/TopBar/AppShell）、Poster、SearchBox、StateViews、ErrorBoundary 等
    hooks/                   useStore（useSyncExternalStore）、useResource（带 AbortSignal 的加载器）
    styles.css               RED CINEMA 语义 token（浅色/深色）、响应式断点 860px、安全区、焦点环、reduced-motion
  __tests__/                 node --test 单测（不 import React 组件、不访问真实 localStorage）
  scripts/generate-icons.mjs 图标生成器
```

## 本机数据（localStorage，前缀 `hongguo.web.v1.`）

| key | 内容 | 说明 |
|---|---|---|
| `library.v1` | `{ schemaVersion: 1, items, history, meta }` | 收藏/追剧（`library:<seriesId>`）、观看历史（按剧记住最近一集）、标题/封面缓存 |
| `progress.v1` | `{ schemaVersion: 1, entries, meta }` | 每集进度（`series:<sid>:episode:<vid>`，intent `sample`/`seek`）、续播位置由 `computeResumePosition` 计算 |
| `settings.v1` | `{ schemaVersion: 1, savedAt, settings }` | 仅白名单字段（theme / playback.autoNext / playback.defaultQuality 等），设备本地字段被 core 忽略 |

- 不保存任何播放地址/签名 URL、账号凭据、Cookie 或代理密码。
- 云同步（HongGuo Sync）未在网页版启用；清除站点数据会丢失本机记录。
- 写入失败（配额/隐私模式）会回滚内存状态并在界面提示；`localStorage` 不可用时退化为内存后端（仅本次会话有效）。

## 播放限制（如实说明）

- 只使用 HTML5 `<video>`（`controls playsInline preload="metadata"`），不内置 MSE/HLS 播放器。
- `type: 'mp4'`（或可识别为直接可播的非 HLS 源）直接作为 `src`。
- `type: 'hls'`：仅当 `video.canPlayType('application/vnd.apple.mpegurl')` 非空时直接作为 `src`；否则不创建/不填充 `<video>`，显示
  “当前浏览器不支持原生 HLS 播放（本版本未内置 MSE/HLS 播放器），请使用 Safari 或桌面版。”
- `type: 'other'` 与无可用源：显示明确中文提示，不把地址交给播放器。
- 进度每 5 秒 / 暂停 / 结束（或 ≥95%）写入本机，结束标记 `completed`；进入播放页在 `loadedmetadata` 后按 `computeResumePosition` 恢复，用户拖动写入 `intent: 'seek'`。
- 上一集/下一集按 `vidIndex` 排序（`pickNextEpisode`）；自动连播读取设置 `playback.autoNext`，自动跳转后带 `?autoplay=1` 尝试播放，被浏览器拦截时提示手动点击。

## PWA

- 生产构建注册 `./sw.js`；开发模式不注册。
- 缓存：安装时缓存 `./`、`./index.html`、`./manifest.webmanifest`、3 个图标；导航请求 network-first 回退缓存 index；同源 `assets/` 与上述外壳文件 cache-first 并回写；`/api/`、非 GET、跨域及其它同源请求不拦截/不缓存。
- 离线时只能打开已缓存的应用外壳，无法搜索或获取播放地址（`/api` 不缓存）。

## 未验证 / 限制

- 本机无真实内容源：搜索上游当前返回 HTTP 444（服务端已优雅映射为 `UPSTREAM_ERROR`），内容架为空；播放页 MP4 真实解码与 `timeupdate/ended` 进度落盘未经真实媒体文件人工验证。
- 未在真实手机/桌面浏览器矩阵（Safari、Chrome Android 等）上做人工验收；仅验证了本机 Node 单测、Vite 构建、静态断言与 Electron Chromium 冒烟。
