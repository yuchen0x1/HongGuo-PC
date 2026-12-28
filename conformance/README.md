# HongGuo Sync 一致性夹具（conformance/sync）

本目录是 HongGuo Sync 协议（`protocolVersion: "1.0"`，规则版本见 `manifest.json` 的 `rulesVersion`）的**纯数据 JSON 夹具**，
用于把冲突解决、时间规范化/总排序、实体 ID、变更校验、客户端队列重基与退避等确定性规则固定下来，供各平台实现对照。

- `manifest.json`：夹具清单、各文件覆盖范围、断言语义与版本升级规则（先读它）。
- `protocol.json`：版本协商（N/N-1 区间交集取最高主版本、次版本取较小值）、`normalizeUpdatedAt`、`compareOps`、实体 ID 构造/解析、`validateChange`。
- `library.json` / `watch.json` / `playback-progress.json` / `resume-pointer.json` / `settings.json` / `device.json` / `download.json`：`resolveChange` 冲突夹具（输入 `current`、`incoming`、`dataVersion`、`now` → 期望 `status`/`reason`/`record`/`ignoredFields` 等）。
- `client-queue.json`：`rebasePending(pending, snapshot)`（快照重基：墓碑不复活、墓碑已被 GC 压缩后旧离线修改丢弃、watch 代际）与 `retryDelay(attempt, options)`（指数退避 + 确定性抖动，上限 60s）。

## 当前消费方与限制（如实说明）

- 夹具目前**仅由 JS 参考实现及其测试消费**：`src/core/sync/*.mjs` 为参考实现，
  `src/core/__tests__/sync-protocol.test.mjs`、`sync-conflict.test.mjs`、`sync-client-engine.test.mjs` 逐一执行夹具；
  `server/sync/__tests__/sync-e2e.test.mjs` 端到端验证服务端与客户端引擎的同类规则。
- Kotlin / Swift / ArkTS 原生端**尚未接入、尚未在本目录的夹具上执行**；`conformance/README.md` 与 `manifest.json`
  仅声明夹具用途，不表示已完成跨语言验证。原生端实现时应直接读取本目录 JSON 并逐条断言（`expected.status=ignored`
  要求记录保持 `current` 不变；`expected.ignoredFields` 顺序不敏感）。
- 夹具不依赖任何运行时（无脚本、无时间函数）；时间均为毫秒整数，`now` 由调用方注入，不取系统时钟。
- 参考实现当前边界：`settings` 嵌套字段按点分键扁平化；`watch` 重新观看需声明高于清除代际的 `generation`；
  记录不存在（`current=null`）且 `baseVersion>0` 的变更一律 `ignored` / `STALE_BASE`（墓碑过保留期被压缩后，删除前离线修改不得复活记录）。

## 版本升级规则

规则或夹具语义发生任何变化时：提升 `manifest.json` 的 `rulesVersion`（破坏性变化同时提升 `protocolVersion` 主版本），
在 `manifest.json` 的 `notes` 说明迁移；同主版本内的次版本只做向后兼容的加法（新字段/新夹具），不改变既有夹具期望值。
