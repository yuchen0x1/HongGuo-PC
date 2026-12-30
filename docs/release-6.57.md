# 红果短剧 6.57 发行回执：依赖 overrides 修复与 Android 播放竞态修复

更新日期：2026-12-30（北京时间）。
状态：**Windows x64 正式版 v6.57 已发布**（2026-12-30 21:20 北京时间），6.56→6.57 真实应用内更新已验证；正式支持平台仍仅为 Windows x64，其他平台保持预发布候选或源码状态。冻结源码 `79bd329e5587616f3812fb6fec45c586d5dec6fd`。

## 公开资产与更新链路

### 正式版 v6.57（Windows x64，latest）

| 文件 | 大小（字节） | SHA-256 |
| --- | --- | --- |
| `hongguo-downloader-6.57-win-x64-setup.exe` | 157,221,388 | `17366fa7e662744abf5d073ded5d6d637929f64470953fc1e9ca7638b30b8cd1` |
| `latest.yml` | 455 | `3ba0a98d8752d7036fc895b834c15ff657e57d2449407b925a83d3fc8a0ffdd9` |

- `latest.yml`：`version: 6.57.0`，`sha2` 与安装器一致，含 `sha512` 与 `size: 157221388`；6.56 及更早 Windows 用户通过应用内更新检查可发现并升级到 6.57。
- 发布链路：main Test `52755738873`、Platform artifacts `52755738718`、CodeQL `52755738732` 成功 → 标签 Test `52756603070` 成功 → Windows x64 release candidate `52756603196` 成功 → 受控发布 `52758492645` 成功 → README 同步 `52758618078`（提交 `839f5c4`）成功 → **Verify live Windows update `52758958497`（v6.56→v6.57）成功**（旧版显示更新提示、下载校验、安装重启、隔离资料保留且版本为 6.57.0.0）。
- `previousRelease` 为真实上一正式版 `6.56.0`（SHA-256 `e0fd9119b1b3f23cc70696a40c93b96c42c3d1aa830f204d18f65095c753e1c6`）；下一轮 bump 到 `6.58.0` 时必须把 `previousRelease` 改为 `6.57.0` 及上述安装器 SHA-256。
- 发布前核查：开放 Issue / PR / Code scanning / Dependabot 告警均为 0；无其他远程分支，仅 `main` 与标签。

## 本轮变更

- **依赖覆盖修复**：`package.json` 中重复的 `overrides` 键被合并为单一配置，恢复被静默丢弃的 `@electron/asar` 4.3.4、`cross-spawn` 8.0.0 与嵌套 minimatch 3.1.5 / 5.1.9 锁定；`minimatch` 11.0.25 仅作用于 `app-builder-lib` 与 `@electron/universal`，避免与 `filelist` / `dir-compare` 的嵌套版本冲突导致 `npm sbom` 校验失败；`tar` 8.2.2、`semver` 7.8.6 保持；重新生成 `package-lock.json`。
- **防回归检查**：`scripts/check-release-version.cjs` 新增 JSON 重复键检测与 `package.json` / `src/core/version.mjs` / Android `Models.kt` 三处版本一致性断言；移除 `server/__tests__/app.test.mjs` 中硬编码的 `6.56.0` 版本字面量。
- **Android 播放修复**：`PlayerScreen` 等待分集详情加载完成（或失败）后再准备 MediaItem，修复播放地址早于分集详情返回时媒体项 `vidIndex=0` 导致后台进度采样写成第 0 集的问题；新增 `shouldPreparePlayback` 单测（`:app` 6→7 项）。
- **Android 后台播放源码**：纳入 6.56 之后已有的 MediaController 连接 PlaybackService、本机续播与后台进度采样改动，并同步 `PRODUCT_VERSION` 到 6.57.0。
- **版本与说明**：产品版本升至 6.57.0，安装器命名与平台工件命名同步 6.57，`previousRelease` 更新为 6.56.0；`docs/releases/release-notes.md` 新增 6.57 条目；Windows 桌面端运行逻辑、数据格式与更新链路与 6.56 相同。

## 同提交 CI 与验收证据

| 证据 | 运行 / 位置 | 实测结果 |
| --- | --- | --- |
| main Test | `52755738873`（`79bd329`） | 成功：既有单元测试 + 平台检查、`npm audit --omit=dev --audit-level=high` 0 漏洞、`npm sbom` 通过 |
| Platform artifacts | `52755738718` | 成功：Web 真实 MP4 验收、Docker 镜像与健康检查、Linux AppImage/deb 构建与安装启动、macOS 静态配置 |
| CodeQL | `52755738732` | 成功 |
| 标签 Test / Windows 候选 | `52756603070` / `52756603196` | 成功（单元 + 平台检查、安装器隔离安装、同版本重装、6.56.0→6.57.0 真实安装器升级） |
| 受控发布 / README 同步 / 在线更新 | `52758492645` / `52758618078` / `52758958497` | 全部成功；6.56→6.57 应用内更新提示、下载校验、安装重启与资料保留验证通过 |
| 本机依赖验证 | `.local/analysis/lock-check`（按锁文件隔离 `npm ci`） | 成功安装 290 个包；`npm audit`（生产 + 开发全树）0 漏洞；`npm sbom --package-lock-only` 通过（366,243 字节 CycloneDX） |
| 本机 Android 工具链 | `scripts/check-android-build.cjs` | JDK 21 + Gradle 8.9 + SDK 35：`:core:test` 21/21、`:app:testDebugUnitTest` 7/7；3 个 debug APK aapt2 校验通过 |

- 本机完整 `npm test` 受本地 safe-delete 批量清理策略影响有 5 项环境性失败（与 6.55/6.56 相同），其余检查通过；最终以 CI 为准。

## 未验证与限制（不因发布而消失）

- **Windows**：运行时逻辑与数据格式与 6.56 相同；既有缺口保持（无安装版逐集实播/整集连播/声音输出/真机人工拖动、Windows 10 独立实机验收）；仅 ByteVC2 分集不支持；上游搜索本机仍为 HTTP 444。
- **Android**：3 个 APK 为 debug 签名，未 `adb install`、未真机/模拟器运行、无真实上游播放验收、无 release 签名；后台播放与进度续播需真机复核。
- **Linux / Web / Docker**：仍为 `v6.56-beta.2` 预发布候选与 CI 证据，本轮未重新发布跨平台工件；不构成正式支持。
- **macOS / iOS / tvOS / HarmonyOS**：未编译、未签名、未上架、未真机；仅源码与静态契约门禁。
- **HongGuo Sync**：JS 参考实现与测试通过，未接入任何客户端界面，单命名空间单用户原型，不宣称可用。
