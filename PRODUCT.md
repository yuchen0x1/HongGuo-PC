# 红果短剧

## 平台定位与产品目标（长期）

- HongGuo（产品名「红果短剧」）是多平台产品，不再定位为单一 Windows 软件；桌面端保留现有 Electron + React 应用作为 Windows/Linux/macOS 基础。
- **当前正式支持平台只有 Windows x64**（Windows 10/11 共用 NSIS 安装包；当前正式版 6.57，EXE 未签名）。其他平台仅有预发布候选包，不得表述为已支持；平台状态以 [平台支持矩阵](docs/platform-support-matrix.md) 为准。
- **规划平台**：Windows 10、Windows 11；Linux（Ubuntu、Debian、Fedora、Arch Linux 等适配发行版）；macOS（Intel、Apple Silicon）；Android 手机/平板/折叠屏；iPhone/iPad；HarmonyOS（按系统版本与开发能力评估）；Android TV、Google TV、Apple TV、Amazon Fire TV；Android Automotive OS；Web 浏览器、PWA、Docker、NAS 私有部署。
- **智能手表明确不在开发范围**，不纳入路线图或支持矩阵。
- **统一体验**：所有平台保持统一的产品名称、品牌视觉、版本体系、用户账号体系、内容数据模型、收藏/追剧规则、播放记录格式、设置项语义、同步协议与更新公告体系；UI 按设备适配（桌面工作台、移动端、平板自适应、TV 10 英尺、车载安全交互、浏览器），不把桌面 UI 原样搬到其他设备。
- **架构**：共享核心（内容/剧集模型、来源规则、播放与观看记录、收藏追剧、下载任务协议、设置、搜索、更新机制、账号与认证协议、多设备同步协议、错误码与日志）+ 平台适配层（文件系统、网络代理、媒体播放器、后台任务、通知、权限、投屏、窗口管理、更新安装、系统媒体控制）。Electron 的 Node.js API、IPC 与 preload 不是共享接口。
- **开发顺序**：P0 Windows 稳定与统一核心接口 → P1 Linux → P2 macOS → P3 Android → P4 iOS/iPadOS → P5 TV → P6 HarmonyOS → P7 Android Automotive → P8 Web/PWA → P9 Docker/NAS → P10 HongGuo Sync 与统一生态。可编译不等于正式支持，各平台按实际验收情况发布。
- 路线图、技术选型评估、同步协议与 S3 跨平台约束见 [平台路线图](docs/platform-roadmap.md)、[跨平台架构](docs/cross-platform-architecture.md)、[S3 现代影院升级计划第14节](docs/modern-cinema-upgrade-plan.md)。

## 当前源码与后续边界（2026-12-28）

6.55（`v6.55`，2026-12-28 发布，冻结源码 `c9872b04`）：承接 S2.1/S2.2 的12个`src/ui`组件、Modern Cinema语义令牌、路由表、独立详情及首页/发现接入，`a865fd8` 海报地址校验，并新增跨平台规划与 S3 静态边界守卫；`v6.54` 因 CRLF 路由检查失败未发布、标签保留。S2.2 历史839单元+128平台检查、47 GUI与6播放检查见升级计划第13节；6.55 同提交 CI 为840单元+129平台检查，真实安装器升级与6.53→6.55应用内更新见回执。**6.56 已作为 Windows x64 正式版发布（`v6.56`，2026-12-30；6.55→6.56 应用内更新已验证），其后 6.57 维护/安全版（`v6.57`，2026-12-30 发布，冻结源码 `79bd329e`，6.56→6.57 应用内更新已验证）修复重复 `overrides` 键丢失依赖安全锁定、Android 播放页分集信息竞态并更新锁文件（全树审计 0 漏洞），回执见 [release-6.57](docs/release-6.57.md)**；Wave 1 跨平台真实工件以预发布 `v6.56-beta.2` 提供（Test `52548269755`、Windows 候选 `52548269727`、发布 `52646260986`、更新验证 `52646741512`、Platform artifacts `52548201661` 全成功，回执见 [release-6.56](docs/release-6.56.md)）：新增 `src/core` 共享核心、`src/services`/`src/platform` 服务契约与 Electron 适配、HongGuo Sync 参考实现、无头服务端与 Docker 模板、Web/PWA 构建（CI 真实 MP4 解码播放验收）、Linux AppImage/deb（CI 安装启动主窗口）、Android debug APK 及 Apple/HarmonyOS 源码与静态契约门禁；平台检查 138 项。**正式支持仍只有 Windows x64**；Ubuntu 已达「可安装（仅 CI）」，Web/PWA、Docker、Android 系与 AAOS 占位包为「可构建」，Apple/HarmonyOS/macOS 仍「开发中」；所有非 Windows 平台仅以预发布候选包提供、未真机验收、不构成支持；安装版逐集实播等限制不因源码构建而消失。

6.56 已建立共享核心与服务层源码，但**尚未接入现有 Electron 界面**；S3 全页面重写仍未开始。新建/改造文件必须零平台边界违规；仅字节未改旧文件可按SHA-256与违规清单冻结，不能用全仓净减少抵消。仅`src/main.jsx`组合注入具体适配器，App无特权。静态守卫不代替业务规则、Token/a11y和真实行为专项测试。

HongGuo Sync 仍**未接入任何客户端界面**，官方账号进度不等于本机资料同步。6.56 交付的 JS 参考实现包含协议校验、确定性冲突解决、离线队列/游标/墓碑/快照重基引擎与单命名空间单用户服务端（60 项测试通过），但无 TLS/限流/多用户、原生端未消费夹具，不宣称可用。P3–P9 先本地能力和 Sync 契约预留，P10 后逐端启用；下载文件/路径/签名地址/官方 Cookie 不上传。墓碑需 180 天与全部未撤销设备游标越过双条件，过期先快照重基；进度 reset 新代际优先旧完成记录；N/N-1 按主版本、次版本只兼容加法；安全存储不可用拒绝明文回退，保留本地业务并停止 Sync 注册上传。

技术方案均先原型后定案：桌面保留 Electron（6.56 在 CI 构建 Linux AppImage/deb 并完成 deb 安装与主窗口启动冒烟，macOS 仍仅静态检查 + 手动未签名打包开关）；Android 以 Kotlin+Compose+Media3 真实编译 3 个 debug APK（未 adb 安装/未真机），TV 为 Compose for TV 焦点 APK，AAOS 仅驻车安全门占位 APK 且无播放器；iOS 不复用 Node/任意子进程，SwiftUI+AVPlayer 源码未编译，可另评估 FFmpeg 库许可/审核；HarmonyOS NEXT 以 ArkTS/ArkUI 源码验证结构，未编译。Win10 共用资产不等于独立安装/播放/下载/迁移实测通过。智能手表不开发。

## 历史版本记录（以下不代表当前正式版或当前更新行为）

6.9（内部 `6.9.0`）已于 2026-11-13 正式发布，标签 `v6.9`，冻结源码 `65cf664da8e342a1b5114761faf45a9aab01d8df`，仅 Windows x64：修复维护期间退出与更新安装、分集档案缩短、Ctrl+K 悬停导航和搜索等待来源问题。状态、验证与限制见 [发行记录](docs/release-6.9.md)，用户更新说明见 [更新记录](docs/releases/release-notes.md)。6.8 已发布记录见 [6.8](docs/release-6.8.md)。

6.7（内部 `6.7.0`）已正式发布，标签 `v6.7`。修复下载目录误识别、退出保存安全、播放卡顿恢复与切集首帧保护，以及 Ctrl+K 搜索；仅发布和维护 Windows x64，唯一对外安装资产为 NSIS 安装 EXE。应用内更新仅自动提醒并打开 GitHub 下载页。发行、验证及限制见 `docs/release-6.7.md`。

6.5（内部 `6.5.0`）已正式发布，标签 `v6.5`。设置分类锚点导航与关键词搜索、窄窗口播放工具栏更多菜单、下载任务批量整理、观看记录批量移除与 Dependabot 告警复核；仅发布和维护 Windows x64。发行、验证及限制见 `docs/release-6.5.md`。

6.4（内部 `6.4.0`）已正式发布，标签 `v6.4`。播放交互升级（双击全屏、空格长按临时 2 倍速、偏好记忆）、切集保帧防黑屏、系统播放器打开入口、未加密片源取源修复、ByteVC2 明确提示、依赖与协议安全加固，以及 Cyber HUD 界面全面升级。发行、验证及限制见 `docs/release-6.4.md`。

6.3（内部 `6.3.0`）已于 2026-11-05 00:41（Asia/Shanghai）正式发布，标签 `v6.3`，冻结源码 `8a5c3c818955d40786b572458ba6c26cde079660`。修复「更新日志」页偶发无法加载（匿名配额保护与磁盘缓存回退）；仅发布和维护 Windows x64。源码 CI 41865505393、Windows CI 41865505145 通过；6 项资产 SHA256 逐项匹配，真实红果官方素材《归路》两集静音播放、安装/重装/真实 1.80 升级资料保留通过，EXE 未签名。发行、验证及限制见 `docs/release-6.3.md`。

6.2（内部 `6.2.0`）已于 2026-11-04 23:32（Asia/Shanghai）正式发布，标签 `v6.2`，冻结源码 `5452094dd5d1d250d1906131e64b28f257753288`。选集页同系列跨季切换与界面滚动打磨；自 6.2 起仅发布和维护 Windows x64，macOS 不在发行范围。源码 CI 41856223962、Windows CI 41856224017 通过；8 项资产 SHA256 逐项匹配，真实红果官方素材两集静音播放、安装/重装/真实 1.80 升级资料保留通过，EXE 未签名。发行、验证及限制见 `docs/release-6.2.md`。

历史正式版本记录与发行范围见 [平台发行记录](docs/release-platforms.md)。

5.4（内部 `5.4.0`）已于 2026-11-02 18:25（Asia/Shanghai）正式发布，标签 `v5.4`，冻结源码 `e7595c040d328655212a2fb0b315286a6ee914b2`。恢复播放请求签名，增加官网登录、按剧清缓存、观看记录分组与 DLNA 单集投屏。三端16附件远端大小及SHA256匹配；双Mac App与DMG四份Apple公证Accepted、签名/装订、只读挂载与更新ZIP恢复通过。源码CI41425248571、Windows CI41425313110通过232单元及102平台检查；Windows便携11项、安装/重装/真实1.80升级资料保留9项通过，EXE未签名。最终arm64包随机真实两集1080P HEVC/AAC下载和静音约10秒播放通过；x64 Rosetta启动退出通过。

5.3（内部 `5.3.0`）已于 2026-11-01 10:07（Asia/Shanghai）正式发布，标签 `v5.3`，冻结源码 `4be719b775b4cc92233bde9e9f7790462ba87e2d`。新增下载到 NAS、同层封面/简介/NFO、规范分集命名与复用补齐。三端16附件远端大小和SHA256匹配；双Mac App与DMG四份Apple公证Accepted、签名/装订、DMG只读挂载及更新ZIP恢复通过。源码CI 41262056747、Windows CI 41262074332 通过215单元和100平台检查；Windows便携11项、安装/重装/真实1.80升级资料保留9项通过，EXE未签名。最终arm64包真实两集NAS下载、同层7文件、原生打开目录和静音约10秒播放通过；x64经Rosetta界面启动、正常退出通过。

功能与验证边界见 `docs/release-5.3.md`。

上一正式版：**5.2**。macOS 普通主窗口位置和大小恢复。

5.2（内部 `5.2.0`）已于 2026-10-31 15:32（Asia/Shanghai）正式发布，标签 `v5.2`，冻结源码 `cadd99f28b6225ff873b5b7a3c836a71a4933730`。修复 macOS 普通主窗口位置和大小恢复。三端16项附件远端SHA256与大小匹配；双Mac App及DMG四份Apple公证Accepted、签名和装订，最终DMG只读挂载与更新ZIP恢复通过；源码CI 41179681402 与Windows CI 41179708157 通过215单元及98平台检查。最终arm64包窗口恢复、随机真实两集静音播放和x64 Rosetta启动退出通过；10个匿名下载入口通过。Windows EXE未签名。

功能与验证边界见 `docs/release-5.2.md`。

上一正式版：**5.1**。修复了已知问题。

5.1（内部 `5.1.0`）已于 2026-10-30 18:20（Asia/Shanghai）正式发布，标签 `v5.1`，冻结源码 `2f241b1dc096b089a060f01e4aca466111a5fbf8`。三端16项附件远端SHA256与大小匹配；双Mac App及DMG完成Developer ID签名、Apple公证Accepted和装订，最终DMG只读挂载与包内匹配通过；源码CI 41037730494 与Windows CI 41037730786 通过。10个匿名下载入口、最终包账号导航、真实素材静音播放与x64 Rosetta启动通过。Windows EXE未签名。

功能与验证边界见 `docs/release-5.1.md`。

上一正式版：**5.0**。

5.0（内部 `5.0.0`）已于 2026-10-30 15:21（Asia/Shanghai）正式发布，标签 `v5.0`，冻结源码 `1fa218a196478c9bd3908bea9666bc23f23b921f`。三端 16 项附件及其远端 SHA256、大小匹配；双 Mac App 与 DMG 的 Developer ID 签名、Apple 公证 Accepted、票据装订、最终 DMG 只读挂载及包内文件匹配通过；源码 CI 41016309687 与 Windows CI 41016337531 均通过；10 个匿名下载入口、Mac x64 Rosetta 启动、真实素材播放和观看记录界面验收通过。Windows EXE 未签名。

功能与验证边界见 `docs/release-5.0.md`。

上一正式版：**4.9**。

4.9（内部 `4.9.0`）已于 2026-10-30 13:17（Asia/Shanghai）正式发布，标签 `v4.9`，冻结源码 `803796d29cfcb5ac5e5efb3861f46a198e4d3dba`。三端16项附件远端SHA256与大小逐项匹配。双Mac App/DMG完成Developer ID签名、Apple公证Accepted与装订；Windows CI41005635075通过真实素材便携播放、安装、重装和1.80升级资料保留，EXE未签名。

功能与验证边界见 `docs/release-4.9.md`。

上一正式版：**4.8**。

4.8（内部 `4.8.0`）已于 2026-10-30 09:22（Asia/Shanghai）正式发布，标签 `v4.8`，冻结源码 `6f2d20f10df4892aa88a9942096545dfef489539`。三端16项附件远端SHA256和大小逐项匹配。双Mac App/DMG已完成Developer ID签名、Apple公证Accepted和装订；Windows CI40983555096完成真实素材便携播放、安装、重装和1.80升级资料保留，EXE未签名。

自动1080P优先与换档验证边界见 `docs/release-4.8.md`。

上一正式版：**4.7**。

4.7（内部 `4.7.0`）已于 2026-10-29 21:11（Asia/Shanghai）正式发布，标签 `v4.7`，冻结源码 `4aa23b0e620b51a9cc146ccf11e84e95149eb79b`。三端16项附件远端SHA256和大小逐项匹配。双Mac App/DMG已完成Developer ID签名、Apple公证Accepted和装订；Windows CI40877020607完成真实素材便携播放、安装、重装和1.80升级资料保留，EXE未签名。

修复内容与验证边界见 `docs/release-4.7.md`。

上一正式版：**4.6**。

4.6（内部 `4.6.0`）已于 2026-10-29 17:07（Asia/Shanghai）正式发布，标签 `v4.6`，冻结源码 `e2fa54725fb8d60f8982053206e43b18d83cd829`。三端16项附件的远端SHA256与大小逐项匹配。双Mac App/DMG已完成Developer ID签名、Apple公证Accepted和装订；Windows CI40844214407完成便携播放、安装、重装和真实1.80升级资料保留，EXE未签名。

4.6 优化4K与宽窗口片单排版，外观设置增加海报大小、界面与字号调节；默认100%，不根据分辨率自动放大。状态见 `docs/release-4.6.md`。

4.5（内部 `4.5.0`）已于 2026-10-29 15:09（Asia/Shanghai）正式发布，标签 `v4.5`，冻结源码 `1ad8701d6be0950d5f9ba6f5ce8029df22490843`。三端16项附件远端SHA256与大小逐项匹配。双Mac App/DMG已完成Developer ID签名、Apple公证Accepted和装订；Windows CI40831162089安装、重装、真实1.80升级资料保留与静音真实素材播放检查通过，EXE未签名。

分类与题材重复点击换批，四个热播榜保持热度顺序。详见 `docs/release-4.5.md`。

4.4（内部 `4.4.0`）已于 2026-10-29 13:44（Asia/Shanghai）正式发布，标签 `v4.4`，冻结源码 `23860cfde09d953a7b1f1cbe9e20b433dd4b0e18`。三端 16 项附件远端 SHA256 与大小逐项匹配。双 Mac App/DMG 已完成 Developer ID 签名、Apple 公证 Accepted 和装订；Windows CI 40822817019 的便携播放、安装、重装和真实 1.80 升级资料保留通过，EXE 未签名。

3.4（内部 `3.4.0`）已于 2026-10-26 正式发布，标签 `v3.4`。三端 16 项附件的 GitHub SHA256 与大小已核对；双 Mac 应用及 DMG 已完成 Developer ID 签名、Apple 公证和装订，Windows EXE 未签名。冻结源码 `241ada2d604ce65dc15d3c4df3686716ece61865`；后续文档提交不改变标签和已发布包。 Windows [本轮 CI](https://github.com/jackotom/hongguo-drama/actions/runs/40207906101) 的便携播放、新装、重装、1.80 升级与资料保留通过；Mac 冻结源码的随机两集下载、播放、定位、全屏及切集已检查，最终签名包完成 arm64 原生和 x64 Rosetta 隔离启动/退出。未覆盖实体 Intel/Windows、干净 Gatekeeper、长期播放、完整应用内跨版本更新；音轨解码不等于人工听感确认。

上一正式版：3.3（内部 3.3.0，已发布）。改善红果下载自动降级与 Mac 界面缩放，见 `docs/release-3.3.md`。三端 16 项资产已公开并核对远端 SHA256；双 Mac 应用与 DMG 已完成 Developer ID 签名、Apple 公证 Accepted 和装订；Windows CI 安装、重装、跨版本升级与便携媒体检查通过，EXE 未签名。 冻结源码 `1f152862ac9bc23f0a2ad2340a32ad7a62a4aaec`；后续文档提交不改变 v3.3 标签及已发布安装包、更新包和对应源码包的字节。

更早正式版：3.2（内部 3.2.0，已发布）。改善片单缓存与刷新失败恢复，更新保留选中项，错误提示不再挤走发现页海报，见 `docs/release-3.2.md`。更早正式版为 3.1。冻结源码 `fe110c68f9e2a1eceb059be222901d2d37926a5d`；后续文档提交不改变 v3.2 标签及已发布安装包、更新包和对应源码包的字节。
<!-- impeccable:product-schema 1 -->

## Platform
multi-platform（当前正式支持 Windows x64；长期覆盖 Windows、Linux、macOS、Android、iOS/iPadOS、TV、HarmonyOS、Android Automotive、Web/PWA、Docker/NAS；智能手表不开发）

## Product Purpose
面向多端使用者的短剧浏览、搜索、在线播放、下载与跨设备同步产品。桌面端由 Electron 承载 React 界面（当前仅 Windows x64 正式发行），移动、平板、电视、车载、Web/PWA 与私有部署按路线图分期建设；所有平台共享业务模型、数据协议与设计规范，界面按设备形态适配。

## Capabilities and Constraints
当前 Windows 桌面版提供三来源分类浏览与搜索、当天新剧补搜、红果热播榜及链接或剧集 ID 解析、选集下载、队列管理、重试、合并导出、播放续看、后续两集预取、系统画中画、全屏与主窗口小窗、观看记录、追剧提醒、横竖布局、两种画面模式、缓存清理、网络代理和软件更新提醒；剧集与播放数据来自实际服务，不提供模拟片单或假播放。后续跨平台统一账号/同步/播放/下载/设置语义；当前不改变现有 API 与存储格式，不引入 UI 依赖。平台状态严格按支持矩阵记录，可编译/可安装不等于正式支持。

## Brand Commitments
产品名称为「红果短剧」；下载是功能模块。所有平台保持统一品牌与 RED CINEMA 语义令牌；桌面端为成熟影音应用方向：浅暖中性底色、深炭文字、克制红色重点、明确字级和留白。对用户说明作用，不用内部解密技术作为广告。

## Product Principles
内容优先；常用操作直接可达；高风险删除明确确认；网络失败提供恢复路径；所有核心操作支持键盘；平台能力按实际验收发布，智能手表不开发。
