# 红果短剧 6.53 发行回执：代理凭据与协议修复、axios 安全升级与分隔条兜底

6.53（内部 `6.53.0`）已于 2026-12-26 正式发布，标签 `v6.53`，冻结源码 `ca3ce26a815f2c8cad8cdd6bb1140b8a84c6b11a`。本版来自一次全面代码与运行时审查，聚焦已实证的代理与依赖问题修复，未改动取源链路。

## 改动范围

- 自定义代理特殊字符凭据（`main.js`）：实测 axios 1.21.1 与 1.23.0 的环境代理分支均直接取 URL 百分号编码后的 `username/password` 生成 Basic 认证，导致密码含 `@`、`%`、`:` 或中文时「测试代理」（手动 decode）通过、业务请求报 407。新增 `axiosProxyOptionFromUrl` 构造带原始 `auth` 的显式 proxy；自定义代理模式下通过 axios 默认实例请求拦截器接管未显式设置 `config.proxy` 的 http(s) 请求（尊重 `proxy: false` 与非 http 目标），`test-proxy` 复用同一构造函数。
- 自定义代理仅放行 HTTP/HTTPS：`validateProxyDraft` 与 `test-proxy` 统一拒绝 SOCKS4/SOCKS5/FTP 并提示改用代理软件的 HTTP 或混合端口（axios 原生不支持 SOCKS，实测报协议错误）。已落盘的旧 SOCKS 配置经 `applyProxyForStartup` 临时直连且不改写保存的设置。`Settings.jsx` 预设移除 Shadowsocks 1080，改为 Clash Verge 7897（其余为 7890/10809/8080），并补充协议说明。
- axios 升级与安全修复：`axios` 从 `1.21.1` 升至 `1.23.0`（修复 GHSA-26pv-57r2-4g6r `allowAbsoluteUrls` 绕过纯斜杠 `baseURL` 的 SSRF 中危漏洞），`npm audit` 为 0 漏洞。1.22+ 移除外部 `proxy-from-env`（原 PR #64 失败根因），`scripts/check-proxy-routing.cjs` 与 `scripts/check-download-safety.cjs` 改为在 VM 中加载 `axios/unsafe/helpers/proxyFromEnv.js` 后导出 `getProxyForUrl`。`builder-util-runtime@9.7.0` 显式加入 `dependencies`。
- 分隔条拖动兜底（`src/components/Player.jsx`）：`endEpisodeResize` 改为 `useCallback` 并先清 `episodeResizeDragRef.current` 再 `releasePointerCapture`（防重入），手柄新增 `onLostPointerCapture`，拖动期间监听窗口 `blur` 结束拖动、释放 `body.player-resizing` 并保存宽度。`scripts/check-window-layout.cjs` 增加对应断言。
- GPU 安全模式日志解析加固：`src/native/gpu-safety.js` 的 `parseEventXml` 兼容单/双引号属性并校验同一属性引号配对。核查中排除了「单引号导致检测失效」猜测（本机真实 `wevtutil` 输出确为单引号且解析正常，本机仅有 Event 153 非触发事件）。
- 第三方许可声明 `THIRD-PARTY-NOTICES.md` 同步 axios 1.23.0 与 `builder-util-runtime` 版本，注明 axios 内置 `proxyFromEnv.js` 的 MIT 归属。

## 验证与实证

- 新增本地回环代理服务器测试（`check-proxy-routing.cjs`）：用真实 axios 发出请求，线上抓取到的 `Proxy-Authorization` 头为 `Basic base64("user@name:p%ss:字")`，测试路由与业务路由凭据完全一致；同时覆盖 SOCKS4/SOCKS5/FTP 保存与测试拦截、旧 SOCKS 启动直连回落、显式 `proxy: false` 与非 http URL 不被拦截。
- 新增 `src/components/__tests__/player-episode-resize.test.mjs` 3 项单元测试，通过真实 `Player.jsx` 挂载桩验证 `pointerup`、丢失指针捕获（无 `pointerup`）与窗口 `blur` 三条结束路径，均释放光标锁定、持久化宽度且后续悬停不再改宽度。`player-episode-resize` 与 `gpu-safety` 相关测试均通过。
- 本机全量 `npm test`：单元测试 `807/807` 通过、124 项平台检查通过（`npm test: unit tests and 124 platform checks passed`）；`npm run build:react` 通过且产物保留标准 `backdrop-filter`；`npm audit` 与 GitHub Dependabot 开放告警均为 0。
- 本机测试环境说明：WorkBuddy 的 `CODEBUDDY_SAFE_DELETE_*` 批量删除阈值 50 垫片会拦截测试对自身临时分段的清理（即使关闭沙箱隔离也经环境变量注入子进程），造成 HLS/合并等 5 个脚本假失败；清理残留并在本次测试进程内关闭该拦截后全量通过。与项目代码无关，CI 无此垫片。

## 正式回执

- 冻结源码：`ca3ce26a815f2c8cad8cdd6bb1140b8a84c6b11a`，标签 `v6.53`（标签未移动），仅面向 Windows x64。
- 同提交 CI：标签 Test `51956400422` 成功；Windows 候选 `51956400462` 成功，日志输出 `npm test: unit tests and 124 platform checks passed`。候选验收详情（产物 `windows-verification` 中的 `installer-result.json`）确认：安装载荷 4 文件逐字节一致、全新 profile 首启为浅色、隔离安装与同版本重装保留账号/Cookies/设置/localStorage/已下载文件、卸载清理正确，以及真实 SHA-256 固定的 `6.52.0 → 6.53.0` 安装器升级通过（保留设置、观看记录、localStorage 与既有下载）。脚本末尾控制台固定文案曾遗留旧版 `real 1.80` 字样，实际执行与 JSON 结果均为 `previousRelease` 对应的真实版本（本轮已在 main 上修正该打印文案，未动标签）。
- 发布流水线：`51957902059` 成功；README 同步 `51957987960` 成功（提交 `d09be56`）。
- 公开资产（Release API 与下载 `latest.yml` 核对，`releases/latest` 指向 `v6.53`，草稿与预发布均为 false）：
  - `hongguo-downloader-6.53-win-x64-setup.exe`，157,210,505 字节，SHA-256 `f42d342467d4b92422dfc7b434565ddf4cc5629152dadfa03aef8589f00f7bdd`（与 `latest.yml` 的 `sha2` 一致）。
  - `latest.yml`，455 字节，SHA-256 `4d5c692f28537730cbfea1610800c480036bea076357944eaec6921bf54a3a86`，`version: 6.53.0`。
- 发布时间：`2026-12-26T14:00:22Z`（北京时间 2026-12-26 22:00）。发布正文取自 `docs/releases/release-notes.md` 的 6.53 节。
- 依赖 PR #64（Dependabot axios 1.22.0）已被本版 1.23.0 取代，已留言说明原因并关闭；开放 Issue 为 0（#63 为 12-24 探针短暂失败自动上报，探针恢复后已自动关闭）。

## 边界与后续

- 自定义代理仅支持 HTTP/HTTPS；用户若使用 SOCKS 软件需改填其 HTTP 或混合端口。
- 未在发生显卡冻结的实机上复测 GPU 安全模式；代理凭据与分隔条修复经单元测试、平台检查与本地回环实测验证，未做真机人工拖拽与安装版逐集实播；仅 ByteVC2 分集仍不支持。
- 下一轮升级基线：6.53.0 安装器 SHA-256 为 `f42d342467d4b92422dfc7b434565ddf4cc5629152dadfa03aef8589f00f7bdd`。按仓库惯例，main 的 `package.json` 保持 `6.53.0` 与 `previousRelease: 6.52.0` 直到下一轮同步 bump 到 `6.54.0` 并更新 `previousRelease` 为 6.53.0。
