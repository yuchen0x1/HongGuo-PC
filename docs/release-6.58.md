# 红果短剧 6.58 发行回执：应用内更新安装器无法关闭旧进程修复

更新日期：2026-12-31（北京时间）。
状态：**Windows x64 正式版 v6.58 已发布**，6.57→6.58 真实应用内更新已验证；正式支持平台仍仅为 Windows x64。冻结源码 `548cb107e924ccc902f976d2d0297abcfda8078a`（标签 `v6.58`）。

## 公开资产与更新链路

### 正式版 v6.58（Windows x64，latest）

| 文件 | 大小（字节） | SHA-256 |
| --- | --- | --- |
| `hongguo-downloader-6.58-win-x64-setup.exe` | 157,219,262 | `154b80e23907e8a1e62ba87f3e6d3e8997749072cfc42bf3a4e952b928b7cd1d` |
| `latest.yml` | 455 | `74b6e490f1e02015930668a7241ea719ffb4e226f125314c530eb0696a1aa0c1` |

- `latest.yml`：`version: 6.58.0`。6.57 及更早 Windows 用户通过应用内更新检查可发现并升级到 6.58。
- 发布链路：main Test、Platform artifacts、CodeQL 成功 → 标签 Test `52960353626`、Windows x64 候选 `52960353630`（含安装器隔离安装、同版本重装、6.57.0→6.58.0 真实安装器升级）成功 → 受控发布 `52961391193` 成功 → **Verify live Windows update `52961588765`（v6.57→v6.58）成功**（旧版显示更新提示、electron-updater 下载校验、NSIS 安装时旧进程正常退出、重启为 6.58.0.0、隔离资料与本地存储保留）。
- `previousRelease` 为真实上一正式版 `6.57.0`（SHA-256 `17366fa7e662744abf5d073ded5d6d637929f64470953fc1e9ca7638b30b8cd1`）。
- 发布前核查：开放 Issue / PR / Dependabot / code-scanning / secret-scanning 告警均为 0；远程仅 `main` 分支与标签。

## 本轮变更

### 面向用户可感知的修复

- **应用内更新提示“无法关闭应用，请手动关闭后重试”：**旧版客户端关闭按钮默认收进托盘，播放/下载/合并等后台任务也会阻止退出。electron-updater 进行 NSIS 静默升级时，若旧进程因托盘/全屏窗口或后台任务未真正退出，安装器会弹 `appCannotBeClosed` 重试对话框，导致更新卡住、必须手动结束进程。
  - 应用侧：升级安装前先做可中断前置检查（存在下载/等待重试任务、合并/转码任务、设置保存或存储异常时给出明确中文提示并暂缓安装）；确认可安装后进入“更新退出”状态，释放托盘关闭拦截与普通退出清理阻塞，保证旧进程在 NSIS 替换文件前真正退出。
  - 安装器侧：`customCheckAppRunning` 仅在 `${isUpdated}`（应用内更新）分支下，对确切安装的可执行文件强制关闭并带重试轮询；正常手动安装/卸载仍保留原生“应用正在运行”提示，不静默杀进程。

### 变更文件

| 文件 | 变更 |
|---|---|
| `src/native/app-update-installer.js` | 新增 `prepareForInstall` 钩子；`finishInstall` 改为异步，安装前先准备退出；Squirrel 延迟 quit 监听自持生命周期并防重复 |
| `main.js` | 新增 `prepareUpdateInstall` 前置检查与 `finishUpdateInstallExit`；监听原生 `before-quit-for-update` 释放托盘与窗口；`before-quit` 在更新安装阶段直接放行 |
| `build/account-uninstall.nsh` | 新增 `customCheckAppRunning`：更新分支强制关闭旧可执行文件并重试，安装/卸载分支保留原生提示；显式引入 `getProcessInfo`（见下方编译修复） |
| `scripts/check-backend-lifecycle.cjs` | 新增“更新退出释放托盘拦截、跳过普通清理阻塞”用例；补全 `BrowserWindow.getAllWindows` 夹具 |
| `scripts/check-app-update-installer.cjs` | 新增 Windows 安装前必须调用 `prepareForInstall` 的断言；适配异步 `finishInstall` |
| `scripts/check-review-native-2-5.cjs` | Mac 延迟 quit 分支补一次 tick 等待异步 `finishInstall` |
| `scripts/check-windows-installer.cjs` | 新增安装器 include 含 `customCheckAppRunning` 与受控 `taskkill` 的配置断言；`previousRelease` 更新为 6.57.0 |
| `scripts/check-release-version.cjs` | 版本目标与有序版本表加入 `6.58` |
| `package.json` / `package-lock.json` / `src/core/version.mjs` / `Models.kt` | 版本升至 `6.58.0`，工件命名同步 6.58 |

### 打包期修复（自定义 NSIS 宏）

- 首版自定义 `customCheckAppRunning` 在宏内重复声明 electron-builder 已声明的 `CmdPath`/`PowerShellPath`，导致 `variable already declared` 编译失败。
- 该 include 位于 electron-builder 的**共享脚本头**（拼接在 `installer.nsi` 之前），因此定义 `customCheckAppRunning` 会使 `allowOnlyOneInstallerInstance.nsh` 的 `!ifmacrondef` 守卫跳过 `getProcessInfo.nsh` 与 `Var pid`，导致 `${GetProcessInfo}` 报 `Invalid command`。改为在自定义 include 内无条件引入 `getProcessInfo.nsh`（自带 include 守卫，安全）并声明 `Var pid`。
- 上述两点均以项目缓存内的真实 `makensis 3.0.4.1` 按真实包含顺序对**安装器与卸载器两条路径**分别编译验证通过。

## 同提交 CI 与验收证据

| 证据 | 运行 / 位置 | 实测结果 |
| --- | --- | --- |
| main Test | `52957811318`（`9e58dd3`） | 成功：既有单元测试 + 平台检查 |
| main Platform artifacts | `52957811331`（`9e58dd3`） | 成功 |
| CodeQL | `52956865331`（`14303eb`）；发布源码补跑 `52961929386`（`9dc6e81`） | 成功，开放 code-scanning 告警 0 |
| 标签 Test | `52960353626`（`548cb10`） | 成功 |
| Windows 候选 | `52960353630`（`548cb10`） | 成功：NSIS 打包、安装器隔离安装、首启浅色、同版本重装、6.57.0→6.58.0 真实安装器升级 |
| 受控发布 | `52961391193` | 成功：draft→publish、公共 AI update feed 与安装器首字节校验通过 |
| 在线更新 6.57→6.58 | `52961588765` | 成功：旧版显示更新提示、下载校验、安装时旧进程退出、重启为 6.58.0.0、资料与本地存储保留 |
| 本机验证 | 项目内 makensis 3.0.4.1 | 安装器与卸载器两条路径真实编译通过；lifecycle 22/22、更新安装器/关闭到托盘/安装器配置/版本检查全 PASS |

## 未验证与限制（不因发布而消失）

- **Windows**：既有缺口保持（无安装版逐集实播/声音输出/真机人工拖动、Windows 10 独立实机验收）；仅 ByteVC2 分集不支持。
- **其他平台**：Android 仅 debug APK 未真机；Linux、Web/PWA、Docker 仅 CI 验证；macOS、iOS/tvOS、HarmonyOS 未编译未签名；HongGuo Sync 未接入客户端。均不构成正式支持。
