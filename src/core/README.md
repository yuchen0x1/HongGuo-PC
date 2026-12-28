# src/core — 平台无关共享核心

纯 ESM（`.mjs`），承载跨平台业务规则与数据协议，见 `docs/cross-platform-architecture.md` §2–§4 与 `.local/analysis/wave1/CONTRACTS.md` §1。

## 导入规则

- 只能导入 `src/core/**` 内部模块；**禁止**导入 `src/platform/**`、`src/services/**`、`src/native/**`、`src/store.js` 或任何 npm 包。
- **禁止**使用 Node/浏览器/Electron 全局或模块：`window`、`document`、`localStorage`、`fetch`、`process`、`Buffer`、`require`、`fs`、`path`、`electron` 等（`scripts/check-platform-boundaries.cjs` 会静态拦截）。
- 所有导出为纯函数/纯数据：不修改入参、不抛异常（归一化与状态机均对脏输入做确定性降级）、不读取系统时间、不使用 `Math.random()`。时间通过 `now` / `at` 参数注入；下载退避抖动为基于 `taskId + attempt` 的 FNV-1a 哈希。
- 平台层只上报事件/调用函数并执行返回的指令；持久化、网络、媒体播放、文件写入由平台适配层实现。

## 模块

| 模块 | 职责 |
| --- | --- |
| `result.mjs`、`version.mjs` | 已锁定：`ok/fail/cancelled/toFailure/isOk/isFailure`、统一错误码与版本/协议常量 |
| `models.mjs` | 实体归一化（Series/Episode/SourceDescriptor/LibraryItem/PlaybackProgress/WatchHistoryEntry/DownloadTask/UserSettings/DeviceInfo）与稳定实体 ID（`episodeKey`、`libraryEntityId` 等） |
| `settings.mjs` | 默认设置、可同步白名单、设备本地字段、校验/补丁应用/同步投影/迁移（幂等） |
| `library.mjs` | 收藏/追剧/管理/墓碑规则 |
| `playback.mjs` | 播放会话状态机 + 连播与续播位置 |
| `downloads.mjs` | 下载任务状态机、重试退避、并发槽规划、字段校验 |
| `search.mjs` | 关键词归一化、跨来源去重、确定性排序、分页合并 |
| `update-policy.mjs` | 纯 JS 版本解析/比较与更新适用性判定（不联网） |
| `logging.mjs` | 日志/诊断脱敏（敏感键、URL、循环引用与长度限制） |
| `capabilities.mjs` | 平台能力声明与查询（默认全部 false） |

`src/core/sync/**` 属于同步层（W5），不在本目录说明范围内。

## 关键约定（跨模块调用者需知）

- `transitionPlayback(state, event)` 返回 `{ state, effects, accepted, reason? }`；`event` 可为事件名字符串或 `{ type, ... }`。
  状态：`idle/preparing/ready/playing/paused/buffering/retrying/ended/failed/cancelled`；
  事件常量 `PLAYBACK_SESSION_EVENTS`；指令常量 `PLAYBACK_EFFECTS`：
  `request-source`、`request-play`、`pause-playback`、`stop`、`request-next`、`schedule-retry`、`notify-error`。
  非法/未知事件返回 `accepted:false`、原状态值的新拷贝、`effects:[]`，不抛异常。
- `transitionDownload(task, event)` 返回 `{ task, effects, accepted, reason? }`；事件 `DOWNLOAD_EVENTS`
  （`start/progress/pause/resume/complete/fail/cancel/retry/remove`），指令 `DOWNLOAD_EFFECTS`
  （`run-task/halt-task/remove-task`）。`pending → start → downloading`；`resume/retry → pending` 后由
  `planDownloadSlots(tasks, { concurrency })` 决定启动顺序（返回 `{ concurrency, activeCount, freeSlots, start, waiting, pendingCount }`）。
- `validateSettingsPatch(patch)` / `evaluateUpdate(...)` / `validateDownloadTask(task)` 返回 `{ valid, errors }` 等
  纯数据结果；`requireCapability(caps, path)` 返回统一信封（`ok(true)` 或 `CAPABILITY_UNAVAILABLE` 失败）。
- `computeResumePosition(progress, { durationSec })`：`completed` 或无进度返回 0；否则裁剪到 `[0, duration-1]`，保留一位小数。

## 测试

```
node --test src/core/__tests__/core-*.test.mjs
node scripts/check-platform-core.cjs
```

测试位于 `src/core/__tests__/core-*.test.mjs`（Node 内置 `node:test`），不在静态边界守卫的业务扫描范围内。
