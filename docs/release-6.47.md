# 红果短剧 6.47 发行（修复播放取源并同步账号播放进度）

6.47（内部 `6.47.0`）修复了官网加固后无法取分集、取播放源导致视频无法观看的问题，并在用户
登录红果账号后自动同步播放进度与观看记录。下载协议、内容授权范围与本地资料格式均未改动。

## 改动范围

### 1. 分集目录与取源回落

- 官网页面改为返回反爬质询页、旧 `multi_video_detail/preload/v1` 接口返回 HTTP 200 空正文后，
  `fetchEpisodeListFresh` 在两条既有线路都失败时，回落到 App 签名完整目录接口
  `GET /reading/bookapi/directory/all_items/v/`（`signedDirectoryRequest`，V5 签名，
  `need_version=true`，依次尝试 a/b 两个主机）。
- 新增 `parseEpisodeDirectory` 与 `fetchEpisodeListFromDirectory`，返回整部剧完整有序的分集列表。
- 运输层超时、取消或 `aborted` 错误统一转为中文提示「加载超时或连接中断」，不再向界面暴露
  英文底层异常。

### 2. 账号播放进度同步

- `app-source.js` 新增 `signedProgressUploadRequest`（POST
  `/reading/bookapi/read_progress/upload/v1/`，7.3.9.32 画像）。
- `account-session.js` 新增 `uploadProgress`、`reportProgress`、`parseProgressRows` 与
  `progressSync` 状态；同一集 30 秒节流，`ended`/`force` 绕过节流；上报请求串行排队，结果写回
  账号卡片状态。未登录时不发送任何账号请求。
- `refreshHistory` 优先读取 `/reading/bookapi/read_progress/list/v1/`，并用 `multi-detail/v1/`
  补全标题与封面；失败时回退 `read_history/list/v1/`。`ERR_CANCELED` 在两个 catch 中重新抛出，
  避免退出或切换账号时误触发回退请求。
- `main.js` 在 `save-playback-position` 保存本地进度后非阻塞调用 `syncAccountProgress`，仅在
  本地存在账号会话文件时才懒创建账号服务。
- `AccountManagement.jsx` 登录页补充进度同步说明，账号卡片新增「播放进度同步」状态区块。

### 3. 真实素材夹具

- `scripts/fixtures/hongguo-video.cjs` 新增 `downloadAppMedia`：官网播放页不可用时回落 App
  签名目录与播放接口，在 `cencCompatibility` 通过时调用 `decryptMp4Buffer` 解密 CENC-AES-CTR
  （HEVC）分集，并在 `hongguo-source.json` 记录 `encrypted`/`decryption` 字段。

## 验证结果

| 验证项 | 结果 |
| --- | --- |
| 本机 `npm test` | 全部单元测试与 123 项平台检查通过 |
| 取源恢复检查 | 19/19 通过（含目录接口回落与中文错误提示） |
| 下载质量集成检查 | 27/27 通过（真实下载素材含 HEVC 1080x1920 且完成解密） |
| 账号会话单元测试 | 41/41 通过 |
| 播放健康探针 | 目录层、取源层与媒体层全部正常 |
| CI 标签 Test | `49826962079` 成功，提交 `5db8dbc58844f3b6a3676a5cb5b7d98cb7f3cf35` |
| CI Windows 候选 | `49826962128` 成功：`npm test` 输出「unit tests and 123 platform checks passed」；NSIS 隔离安装、同版本重装与 6.46.0→6.47.0 真实安装器升级通过 |
| 发布工作流 | `49830246276` 成功：校验标签、提交、运行来源与安装/清单摘要后公开 |
| README 同步 | `49830427393` 成功 |

本地另用安装版覆盖安装并重启验证：`getFfmpegStatus` 可用、`getAccountStatus` 已登录、
`getAccountHistory({refresh:true})` 返回 49 部云端观看记录、`hongguoResolve` 返回
`source: directory` 与 79 集完整目录（《与君朝朝赴明月》），用户确认视频可正常播放。

## 公开资产

| 资产 | 大小 | SHA-256 |
| --- | --- | --- |
| `hongguo-downloader-6.47-win-x64-setup.exe` | 157,178,853 字节 | `9ee1ff0c5fb103c8e6c693b6394172c2c295844c8649025ff00a2e6bb86cff5f` |
| `latest.yml` | 455 字节 | `1156380e060849aefd3e1a7c214fe3946d57708d9bf39ba8ee345bf03cf7dde8` |

Release 于 2026-12-16 15:16:13 UTC／23:16:13（北京时间）公开，标签 `v6.47`，冻结源码
`5db8dbc58844f3b6a3676a5cb5b7d98cb7f3cf35`。

## 验证边界

- 播放能力仍按线路与分集逐集判断，本轮验证的剧集通过不代表其他剧集或后续分集全部可播。
- 仅提供 ByteVC2 编码的分集仍提示不支持。
- 仅面向 Windows x64；EXE 未签名，系统可能提示「未知发布者」。
- 本地安装验证中遇到旧卸载注册项指向已清理目录导致安装阻断，已清理该残留项后覆盖安装成功，
  账号数据完好；此项为个别机器残留状态，不属于发行包缺陷。
