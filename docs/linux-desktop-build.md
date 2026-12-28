# Linux 与 macOS 桌面构建（Wave 1 候选）

Windows x64 仍是唯一正式支持并发布的桌面平台。Linux（P1）与 macOS（P2）本轮只增加可构建的打包配置与 CI 产物候选；**未实机验证、未签名、不构成正式支持**。

## `package.json` 新增内容

- 脚本：
  - `build:linux`：`npm run build:react && electron-builder --linux --x64 --publish never -c.extraMetadata.homepage=https://github.com/yuchen0x1/HongGuo-PC`
  - `build:linux:dir`：同上但带 `--dir`，输出未打包目录。
- `build.linux`：`AppImage` + `deb`（均 x64）、`category: AudioVideo`、`icon: build/icon.png`、`executableName: hongguo`、`maintainer: HongGuo <yuchen0x1@users.noreply.github.com>`、`artifactName: hongguo-downloader-6.55-linux-${arch}.${ext}`（`6.55` 是当前公共版本号，后续发布需与其它 artifactName 同步更新）、`desktop.entry`（`Name`/`Comment`/`Categories`；`Categories` 最终仍由 `linux.category` 生成 `AudioVideo;`）。
- `-c.extraMetadata.homepage=...` 的原因：deb 目标（fpm）要求 project URL，而 `package.json` 目前没有 `homepage` 字段；该参数显式提供与 `build.publish` 一致的仓库地址，避免依赖本机 `.git/config` 的 remote。它也会把 `homepage` 写进打包后的应用 `package.json`。
- **未新增 `linux.extraResources`/`extraFiles`**：Linux 包暂未内置 FFmpeg/ffprobe。依赖内置 FFmpeg 的解密/合并/转码能力在 Linux 包内不可用；补齐前需要确定二进制来源、GPL 许可与对应源码分发（与 Windows/macOS 同等义务）并做真机验证。
- 未改动 `version`、依赖、`win`/`nsis`/`portable`/`mac`/`publish`/`files` 等既有配置。

## CI 工作流 `.github/workflows/platform-artifacts.yml`

触发：`push`（仅 `main`）、`pull_request`、`workflow_dispatch`（可勾选 `build_macos`）。顶层 `permissions: { contents: read }`，`concurrency` 取消同 ref 旧运行；**不发布 Release、不签名**。

- `web-and-docker`（ubuntu-24.04，25 分钟）：`npm ci` → `npm run build:web` → 断言 `dist-web/index.html` 存在 → `docker build -t hongguo-server:ci .` → `docker run`（`8787:8787`，临时 `HONGGUO_SETUP_KEY=ci-setup-key`）→ 最多 30 次轮询 `GET http://127.0.0.1:8787/api/health` 并断言响应含 `"ok":true` 与 `"status":"ok"` → `if: always()` 输出 `docker logs hongguo-ci` 并 `docker rm -f hongguo-ci`。
- `linux-desktop`（ubuntu-24.04，30 分钟）：安装 `libarchive-tools rpm` → `npm ci` → `npm run build:linux` → 断言 `dist/*.AppImage` 与 `dist/*.deb` 存在并 `ls -lh` → 上传 `hongguo-linux-desktop-candidate`（`archive: true`、`if-no-files-found: error`）；若生成 `dist/latest-linux*.yml` 另行上传 `hongguo-linux-desktop-metadata`（缺失忽略）。
- `macos-desktop`（macos-latest，40 分钟）：常规 push/PR 只运行 `node scripts/check-platform-desktop-config.cjs`。只有手动触发且勾选 `build_macos` 时才执行：`npm ci` → `node scripts/setup-ffmpeg-mac.js "$(node -p 'process.arch')"`（仅宿主架构，从固定源码编译 FFmpeg/x264）→ `npx electron-builder --mac --<arch> --dir --publish never` → `ditto` 把 `.app` 打成 zip → 上传 `hongguo-macos-desktop-candidate-unsigned`（`archive: true`、`if-no-files-found: error`）。不签名、不公证。

之所以把 macOS 真实打包放在手动开关后：`scripts/setup-ffmpeg-mac.js` 从固定源码构建 FFmpeg/x264，依赖外网、`pkg-config`，且 arm64 需要 Apple Silicon runner；该脚本在 CI 上尚未实际跑通，不能让每次 push/PR 都承担高成本且可能失败的编译。

## 未验证与未完成

- 工作流尚未在 GitHub Actions 实际运行；开发机为 Windows，无 Docker，无法在本机执行 Linux/macOS 的 electron-builder。
- Linux：AppImage/deb 未在真实发行版上安装运行；Wayland、托盘、libsecret/密钥环安全存储、自动更新（electron-updater 的 AppImage/`latest-linux.yml` 路径）、文件关联、沙箱均未验证；包未签名；未内置 FFmpeg。仅“可构建候选”。
- macOS：`setup-ffmpeg-mac.js` 在 CI 的可运行性未验证；Developer ID 签名与公证（notarytool）、Keychain 存储、arm64+x64 双架构产物的实机与 Rosetta 验证、自动更新均未完成；历史上 `mac` 配置（dmg/zip 双架构、`identity: "-"`、`notarize: false`、`hardenedRuntime: false`）原样保留，产物仅内部候选。

## 本地静态检查

```bash
node scripts/check-platform-desktop-config.cjs
node scripts/check-workflow-governance.cjs
```
