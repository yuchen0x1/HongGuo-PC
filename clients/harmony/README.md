# HongGuo HarmonyOS NEXT（ArkTS / ArkUI）源码脚手架

> **状态：源码与静态门禁完成；未编译、未安装、未在 DevEco Studio 构建、未在真机或模拟器运行、未上架。**
> 当前仓库在 Windows 环境编写，没有 DevEco Studio / hvigor / ArkTS 编译器；本目录只保证工程结构、源码可读性与共享契约的静态对齐，
> **不代表 HarmonyOS 已支持**。路线图为 P6，支持矩阵中“HarmonyOS NEXT / 纯血鸿蒙”与“HarmonyOS（Android 兼容版本）”均为“未开始”。
> 旧版 HarmonyOS 4 及以下的 Android 兼容路径与本目录无关，需另行评估（复用 Android 路径并单独验收；APK 不能冒充 NEXT 支持）。

## 工程结构（DevEco Studio Stage 模型）

```
clients/harmony/
├── AppScope/
│   ├── app.json5                         # bundleName com.hongguo.harmony、versionCode/Name、图标/名称占位
│   └── resources/base/element/{string,color}.json
│   └── resources/base/media/app_icon.png # 纯色占位图标（非最终设计资产）
├── build-profile.json5                   # products(default) / modules(entry)；signingConfigs 留空
├── oh-package.json5                      # 依赖最小化为空
├── hvigorfile.ts                         # 最小占位（appTasks）
└── entry/
    ├── build-profile.json5               # stageMode / default target
    ├── oh-package.json5
    ├── hvigorfile.ts                     # 最小占位（hapTasks）
    └── src/main/
        ├── module.json5                  # entry 模块、EntryAbility、权限（仅 INTERNET + KEEP_BACKGROUND_RUNNING）
        ├── resources/base/
        │   ├── element/{string,color}.json
        │   ├── media/startIcon.png       # 纯色占位图标
        │   └── profile/main_pages.json   # pages/Index、pages/SeriesDetail、pages/Player
        └── ets/
            ├── entryability/EntryAbility.ets     # UIAbility：onCreate / onWindowStageCreate 加载 pages/Index
            ├── common/Theme.ets                  # 品牌色/间距/圆角/LoadPhase（语义对齐 RED CINEMA）
            ├── common/ErrorCodes.ets             # 19 个共享 ERROR_CODES 与默认中文文案（对齐 src/core/result.mjs）
            ├── model/Models.ets                  # Series、Episode、LibraryItem、PlaybackProgress、SyncChange、DownloadBytes 等 + normalize*
            ├── model/EntityIds.ets               # 与 JS 一致的实体 ID 格式
            ├── model/PlaybackRules.ets           # pickNextEpisode / pickPreviousEpisode / resumePosition / formatDuration
            ├── model/SyncRules.ets               # 排序/代际/墓碑/快照防复活/下载敏感字段剥离纯规则镜像
            ├── services/ContentRepository.ets    # @ohos.net.http 访问 /api，解析 {ok,data}，返回 Result<T>
            ├── store/LibraryStore.ets            # @ohos.data.preferences 保存 JSON，损坏回退，不含凭据
            └── pages/{Index,SeriesDetail,Player}.ets
```

## 与 JS 共享核心的契约核对与修复（静态层面）

本轮对照 `src/core/{models,settings,playback,result}.mjs`、`src/core/sync/{protocol,conflict}.mjs` 与 `conformance/sync/*.json`：

1. `common/ErrorCodes.ets` 新增锁定的 19 个 `ERROR_CODES`、`mapErrorCode`、`isRetryableErrorCode` 与默认文案；`ContentRepository.ets` 原自定义 `INVALID_BASE_URL` / `INVALID_RESPONSE` / `SERVER_ERROR` 不属于共享契约，已改为 `VALIDATION_ERROR` / `UPSTREAM_ERROR` 并透传服务端契约错误码。
2. `model/Models.ets`：`DownloadTask.status` 默认值由非契约 `queued` 改为 `pending` 并补齐别名映射；`bytes` 由数字改为 `DownloadBytes { received, total }`；新增 `WatchHistoryEntry`（`progress` 为 `PlaybackProgress` 对象）与 `SyncChange`；`normalizeSettings` 增加与 JS `normalizeLocale` 一致的 BCP-47 校验（原实现仅判非空）；`normalizeEpisode.access` 默认 `unknown`；`sourceIds` 去空白去重。
3. `model/SyncRules.ets` 新增 `normalizeUpdatedAt`（5 分钟钳制）、UTF-16 码元 `compareUTF16` 与 `compareOps`、`intentTier`、`resolveProgressDecision`（`resetGeneration` 与 `reset > seek/explicit > sample`）、`canReclaimTombstone`（180 天 + 全部未撤销设备 `ackCursor >= dataVersion`）、`shouldDiscardOnSnapshotMissing`（`baseVersion > 0` 丢弃防复活）、`stripDownloadFields`。
4. 上述文件**仅完成源码与静态门禁对齐**；没有 ArkTS 编译、没有安装/运行、没有 conformance 跨语言验证，NEXT 端同步引擎尚未接入。

## 在 DevEco Studio 中打开与真实下一步构建（未在本仓库执行）

所需环境：DevEco Studio 5.0 及以上、HarmonyOS NEXT API 12 SDK（`5.0.0(12)`）、HarmonyOS NEXT 真机或模拟器、本地签名证书。

1. 安装 DevEco Studio 5.0+，在 SDK Manager 中安装对应 API 12 SDK（`5.0.0(12)`）。
2. `File > Open` 选择 `clients/harmony` 目录；等待 hvigor 同步。
   - 若本地 DevEco 模板的 hvigor 插件/`modelVersion` 版本与脚手架不同，按 IDE 提示把 `oh-package.json5`、`hvigorfile.ts`、`build-profile.json5` 调整为当前模板版本；
   - 本目录没有提交 `hvigor/`、`oh-package-lock.json5`、`.hvigor/` 等生成物，首次同步会在本机生成。
3. **签名/证书不提交**：`build-profile.json5` 的 `signingConfigs` 故意为空数组，`products[0].signingConfig` 仅为模板占位 `"default"`。请在 `File > Project Structure > Signing Configs` 使用本地自动签名或调试证书生成配置，证书/密钥库（`.p12`、`.cer`、`.p7b`、`build-profile.json5` 中的本机路径与密码）不得进入仓库；CI 签名应由受控密钥注入。
4. 编译 HAP：`Build > Build Module(s) > Build Module 'entry'`（或使用 DevEco 自带 hvigorw 执行 `assembleHap`）；按当前 SDK 修正 ArkTS 严格类型/UI 事件签名诊断。
5. 模拟器/真机运行：选择 `entry` 模块 → Run。首次运行需在本机生成签名并接受系统调试授权。
6. 服务器地址：默认 `http://127.0.0.1:8787`，可在应用“设置 > 服务器”中修改（`ContentRepository.setBaseUrl`，仅设备本地配置）。模拟器访问宿主机/真机访问局域网时需改为可访问地址；生产必须 HTTPS。明文 `http://` 需在 `module.json5` 或网络安全配置中按 HarmonyOS 要求显式允许（NEXT 默认可能拦截明文流量，需实测并按官方文档配置，不全局放开）。

## 权限说明（module.json5）

| 权限 | 用途 | 说明 |
| --- | --- | --- |
| `ohos.permission.INTERNET` | 访问用户配置的 `/api` 服务端（目录/搜索/播放地址） | 必需 |
| `ohos.permission.KEEP_BACKGROUND_RUNNING` | 为后续后台音频播放预留 | **仅声明权限不等于可后台播放**：还需在 `module.json5` 增加 `backgroundModes: ["audioPlayback"]`、在代码中用 `backgroundTaskManager.startBackgroundRunning` 申请长时任务，并在 AppGallery 上架时接受审核与隐私说明；当前未实现后台播放/长时任务 |

未声明通讯录、定位、相机、麦克风、存储读写等无关权限。

## 安全与数据边界

- 播放地址（`PlayData.sources[].url`，通常带签名/时效）只赋给 `Video` 组件，不写日志、不写入 `preferences`、不进入错误文案；`ContentRepository` 的错误文案为固定中文或经脱敏（`https?://\S+` → `[链接已隐藏]`）。
- `LibraryStore` 只保存收藏/追剧/管理、播放进度、共享设置、`localActorId`；`localActorId` 不是 HongGuo Sync 的 `deviceId`。
- 同步令牌、官方账号会话/Cookie 等凭据**不得**写入 `preferences`、文件或日志；应使用系统安全存储（Asset Store Kit / KeyStore 等）。安全存储失败时必须按“不可用”处理（提示重新登录或停止同步），不得降级明文。当前脚手架没有登录/同步页面，因此不保存任何凭据。
- 不同步、不保存任何 Node/桌面端桥接代码。

## 后续验证清单（均未完成）

- [ ] 在 DevEco Studio 中完成 hvigor 同步与编译（API 12）；按当前 SDK 修正 ArkTS 严格类型/UI 事件签名诊断（尤其 `Video` 回调 `event` 类型与毫秒单位）。
- [ ] 验证 `ContentRepository` 对真实服务端 `/api` 的信封解析、错误映射与脱敏；明文 HTTP 的网络安全配置。
- [ ] **NEXT 媒体能力**：`Video` 组件对 HLS（`.m3u8`）/MP4 与常见编码的播放支持、切集、全屏与横竖屏；不支持编码（如 ByteVC2 等）的错误提示；必要时评估 `@ohos.multimedia.media` AVPlayer 替代与后端起播能力。
- [ ] **后台音频/长时任务**：`backgroundModes` + `backgroundTaskManager` + 审核文案；锁屏/切后台行为；不能把声明权限当作已实现。
- [ ] **安全存储**：接入 Asset Store Kit / KeyStore 保存同步令牌与账号会话，验证失败不降级、卸载重装与备份行为。
- [ ] **ArkUI 性能与可达性**：长列表（考虑 `LazyForEach` + `IDataSource`）、大字体/无障碍朗读、深色模式、平板/折叠屏适配（`deviceTypes` 含 phone/tablet）。
- [ ] **数据持久化**：`preferences` 损坏回退路径、版本迁移（P10 数据迁移设计）、写入失败提示。
- [ ] **上架**：AppGallery 审核、资质与内容合规、隐私声明、签名/发布流程；HarmonyOS NEXT 与旧版 Android 兼容路径分别登记。
- [ ] HongGuo Sync（P10）接入与多设备冲突验证；当前“设置”页如实显示“未接入”。
- [ ] 真机验收并满足支持矩阵规则后，才可更新 `docs/platform-support-matrix.md` 状态。
