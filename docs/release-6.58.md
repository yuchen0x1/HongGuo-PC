# 红果短剧 6.58 发行回执：应用内更新安装器无法关闭旧进程修复

更新日期：2026-12-31（北京时间）。
状态：源码修复与本地验证完成，待 CI 构建与正式发布。冻结源码见发布提交；发布结果以回执更新为准。正式支持平台仍仅为 Windows x64。

## 本轮修复（面向用户可感知）

- **应用内更新安装时提示“无法关闭应用，请手动关闭后重试”：**旧版客户端关闭按钮默认收进托盘，且播放/下载等后台任务会阻止退出。electron-updater 进行 NSIS 静默升级时，若旧进程因托盘/全屏窗口或后台任务未真正退出，安装器会弹 `appCannotBeClosed` 重试对话框，导致更新卡住、用户必须手动结束进程。
  - 应用侧：升级安装前先做一次可中断的前置检查（有下载/等待重试任务、合并/转码任务、设置保存或存储异常时给出明确提示，不强行安装）；确认可安装后进入“更新退出”状态，释放托盘关闭拦截与普通退出清理的阻塞，保证旧进程在 NSIS 替换文件前真正退出。
  - 安装器侧：`customCheckAppRunning` 仅在 `${isUpdated}`（应用内更新）分支下，对确切安装的可执行文件执行强制关闭并带重试轮询；正常手动安装/卸载仍保留原生“应用正在运行”提示，不静默杀进程。

## 变更文件

| 文件 | 变更 |
|---|---|
| `src/native/app-update-installer.js` | 新增 `prepareForInstall` 钩子；`finishInstall` 改为异步，安装前先准备退出；Squirrel 延迟 quit 监听自持生命周期并防重复 |
| `main.js` | 新增 `prepareUpdateInstall` 前置检查、`finishUpdateInstallExit`/`requestUpdateQuit`，监听原生 `before-quit-for-update` 释放托盘与窗口；`before-quit` 在更新安装阶段直接放行 |
| `build/account-uninstall.nsh` | 新增 `customCheckAppRunning`：更新分支强制关闭旧可执行文件并重试；安装/卸载分支保留原生提示 |
| `scripts/check-backend-lifecycle.cjs` | 新增“更新退出释放托盘拦截、跳过普通清理阻塞”用例 |
| `scripts/check-app-update-installer.cjs` | 新增 Windows 安装前必须调用 `prepareForInstall` 的断言；适配异步 `finishInstall` |
| `scripts/check-windows-installer.cjs` | 新增安装器 include 含 `customCheckAppRunning` 与受控 `taskkill` 的配置断言 |
| `scripts/check-release-version.cjs` | 版本目标与有序版本表加入 `6.58` |
| `package.json` / `package-lock.json` / `src/core/version.mjs` / `Models.kt` | 版本升至 `6.58.0`，工件命名同步 6.58 |
| `scripts/check-windows-installer.cjs` `previousRelease` | 更新为真实上一正式版 `6.57.0` 及其安装器 SHA-256 |

## 本机验证

- `node scripts/check-backend-lifecycle.cjs`：22/22 通过（含新增更新退出用例）。
- `node scripts/check-app-update-installer.cjs`：通过（Windows 安装前准备退出、Mac 延迟 quit 生命周期）。
- `node scripts/check-close-to-tray.cjs`：通过。
- `node scripts/check-windows-installer.cjs --config`：Release configuration PASS。
- `node scripts/check-release-version.cjs`：PASS（版本一致性/有序版本/未发布校验）。
- `node --check main.js`、`node --check src/native/app-update-installer.js`：语法通过。

## 未验证与限制

- 安装版真实应用内更新（6.57→6.58）需在 Windows CI 与实机验证；本机无完整打包工具链与 FFmpeg 构建环境，未在本机产出安装包。
- 仅 Windows x64 为正式支持；其他平台工件维持既有预发布/源码状态，不构成正式支持。
