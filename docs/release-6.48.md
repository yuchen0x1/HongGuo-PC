# 红果短剧 6.48 发行（自动补找更高清片源）

6.48（内部 `6.48.0`）改进画质取源：当默认 App 线路只返回较低清晰度（如 720P）时，
自动按序尝试其余内置 App 线路补齐更高清片源（最高 1080P）。下载协议、内容授权范围与
本地资料格式均未改动。

## 改动范围

### 1. App 取源画质升档（`src/native/app-source.js`）

- `fetchAppPlayUrlFresh` 记录首个成功线路的索引 `selectedIndex`。主模型解析后若当前分辨率
  低于目标（自动画质目标 1080，手动档位按所选档位），调用 `tryQualityUpgrade` 依次询问
  索引之后的 App 线路：`preload-alternate`、`video_tab` GET、单集 `video_model`。
- 升档探测的边界：
  - 遇到 `player` 或 `model` 线路即停止，`source-only` 上游线路不参与升档；
  - 单条线路请求上限 1.5 秒，总预算受 `overallDeadline` 约束，剩余不足 300ms 即停止；
  - 遵守 `signal` 取消，诊断事件照常记录 `source-request` 观测；
  - 找到更高分辨率即采用，达到目标分辨率提前结束；修复后的模型仍走
    `validateAppModelIdentity` 与 `parseAppPlayModel`，单集 `video_model` 保留完整时长。
- 主模型为低清时不改变原有可播结果；升级失败或没有更高清时保留原结果，不把可播分集变成报错。
- 严格指定 1080P（不允许降级）且主模型抛出 `QUALITY_UNAVAILABLE` 时，也会在剩余 App 线路
  中查找 1080P，全部线路都没有时才抛出该错误。
- 手动固定 720P 等较低档位时不会触发升到更高分辨率的探测（目标等于当前档位）；受保护模型
  保持终态不参与升级。

### 2. 回归测试

- 新增 `src/native/app-source-quality-upgrade.test.cjs`（7 项）：主线路 720P 时升档到后续线路
  1080P、无更高清时保留原结果、超时/失败不致命、严格 1080P 找不到仍报 `QUALITY_UNAVAILABLE`、
  手动固定 720P 不升档、取消语义与请求顺序约束。
- `scripts/check-app-source-v5.cjs` 的合成片源由 720P 调整为 1080P（含 `vwidth`/`vheight`），
  以匹配新逻辑下的预期取源结果。

## 验证结果

| 验证项 | 结果 |
| --- | --- |
| 本机单元测试 | 794/794 通过（含新增 7 项画质升级回归） |
| 画质升级回归 | `node --test src/native/app-source-quality-upgrade.test.cjs` 7/7 通过 |
| 版本矩阵 | 7569 版本对、等价版本、非法版本与未发布版本检查通过 |
| 发行说明模板 | 46 个历史发行节提取与拒绝用例通过 |
| 真实取源抽查 | 随机 36 个在播分集默认取源均取得 1080P（App 线路）；修复后复测 2 集仍为 1080P |
| CI 标签 Test | `50063695467` 成功，提交 `4471b76e2fb39c1f52d73a94fec17bcd833c15ee`，`npm test` 输出「unit tests and 123 platform checks passed」 |
| CI Windows 候选 | `50063695530` 成功：`npm test` 输出「unit tests and 123 platform checks passed」；NSIS 隔离安装、启动元数据、账号保留、实际卸载、同版本重装与 6.47.0→6.48.0 真实安装器升级通过 |
| 发布工作流 | `50066231557` 成功：校验标签、提交、运行来源、安装回执与安装/清单摘要后公开 |
| README 同步 | `50066372970` 成功 |

本机 `npm test` 全量运行时，5 个依赖批量删除临时目录的平台检查脚本因本地沙箱单次批量删除上限
失败，单独重跑全部通过（与 6.46／6.47 记录的本地环境边界一致）；CI 上同一套检查 123 项全部通过。

## 公开资产

| 资产 | 大小 | SHA-256 |
| --- | --- | --- |
| `hongguo-downloader-6.48-win-x64-setup.exe` | 157,179,461 字节 | `af8aa7c1bb2a9ab91ecbdfb055f75c3adef7d07d3f0ead0a6529b2d6cba1236f` |
| `latest.yml` | 455 字节 | `17dd7ff78b9ca619e22e147f256c98ed4c4ecb0a5b08ed47f0874635c14e3cdb` |

Release 于 2026-12-17 13:40:39 UTC／21:40:39（北京时间）公开，标签 `v6.48`，冻结源码
`4471b76e2fb39c1f52d73a94fec17bcd833c15ee`。

## 验证边界

- 本轮未执行本地安装版逐集实播与用户实机播放确认；画质结论来自真实取源抽查与单元回归，
  安装结论来自 CI 隔离安装链路。
- 播放能力仍按线路与分集逐集判断，本轮抽查通过不代表其他剧集或后续分集全部可播。
- 手动固定 720P 等较低档位时不会自动升到 1080P，这是有意保留的行为。
- 仅提供 ByteVC2 编码的分集仍提示不支持。
- 仅面向 Windows x64；EXE 未签名，系统可能提示「未知发布者」。
