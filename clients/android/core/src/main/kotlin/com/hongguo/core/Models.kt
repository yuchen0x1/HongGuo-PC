package com.hongguo.core

/**
 * HongGuo 共享核心数据模型（Kotlin 版）。
 *
 * 字段语义与 docs/cross-platform-architecture.md §3.1 及 .local/analysis/wave1/CONTRACTS.md §1
 * 中 JS 版 `src/core/models.mjs` 对齐：ID 一律为字符串，时间/版本为整数或 Long，未知字段忽略。
 * 本模块为纯 Kotlin/JVM 代码，不依赖 Android API，可直接跑 JVM 单测。
 */

/** 产品与协议常量（与 src/core/version.mjs 对齐；仅作脚手架声明，发版由主协调者统一更新）。 */
object CoreVersion {
    const val PRODUCT_VERSION: String = "6.58.0"
    const val CORE_PROTOCOL_VERSION: String = "1.0"
    const val SYNC_PROTOCOL_VERSION: String = "1.0"
}

/** 剧集（Series）。 */
data class Series(
    val seriesId: String,
    val title: String,
    val coverUrl: String = "",
    val summary: String = "",
    val totalEpisodes: Int = 0,
    val sourceIds: List<String> = emptyList(),
    val updatedAt: Long = 0L,
)

/** 分集（Episode）。唯一键为 (seriesId, vid)；顺序以 vidIndex 为准。 */
data class Episode(
    val seriesId: String,
    val vid: String,
    val vidIndex: Int = 0,
    val title: String = "",
    val durationSec: Double = 0.0,
    val access: String = "",
    val sourceId: String = "",
)

/** 内容来源描述（来源优先级与访问边界由 core 解释，抓取实现不在 UI/core）。 */
data class SourceDescriptor(
    val id: String,
    val kind: String = "",
    val enabled: Boolean = true,
    val capabilities: List<String> = emptyList(),
    val priority: Int = 0,
)

/** 收藏/追剧/管理（同一 LibraryItem 规则；删除写墓碑）。 */
data class LibraryItem(
    val seriesId: String,
    val title: String = "",
    val coverUrl: String = "",
    val favorite: Boolean = false,
    val followed: Boolean = false,
    val managed: Boolean = false,
    val tombstone: Boolean = false,
    val updatedAt: Long = 0L,
)

/** 播放进度意图：自动采样 / 主动拖动 / 显式重置 / 显式保存（兼容旧草案）。 */
enum class PlaybackIntent(val wire: String) {
    SAMPLE("sample"),
    SEEK("seek"),
    RESET("reset"),
    EXPLICIT("explicit");

    companion object {
        /** 未知值回退为 SAMPLE（与 JS 归一化默认值一致）。 */
        fun fromWire(raw: String?): PlaybackIntent =
            entries.firstOrNull { it.wire.equals(raw, ignoreCase = true) } ?: SAMPLE
    }
}

/**
 * 播放进度（PlaybackProgress）。
 * 每集进度键为 (seriesId, vid)；与官方账号进度分开存储来源。
 */
data class PlaybackProgress(
    val seriesId: String,
    val vid: String,
    val vidIndex: Int = 0,
    val positionSec: Double = 0.0,
    val durationSec: Double = 0.0,
    val completed: Boolean = false,
    val intent: PlaybackIntent = PlaybackIntent.SAMPLE,
    val resetGeneration: Int = 0,
    val updatedAt: Long = 0L,
    val updatedBy: String = "",
)

/** 观看历史条目（本机记录与官方账号记录不混为同一实体，用 source 区分）。 */
data class WatchHistoryEntry(
    val seriesId: String,
    val lastVid: String = "",
    val lastVidIndex: Int = 0,
    val lastPlayedAt: Long = 0L,
    val progress: Double = 0.0,
    val source: String = "local",
)

/** 下载任务状态（跨平台枚举；文件写入与校验由平台层实现）。 */
enum class DownloadStatus(val wire: String) {
    QUEUED("queued"),
    RUNNING("running"),
    PAUSED("paused"),
    COMPLETED("completed"),
    FAILED("failed"),
    CANCELLED("cancelled");

    companion object {
        fun fromWire(raw: String?): DownloadStatus =
            entries.firstOrNull { it.wire.equals(raw, ignoreCase = true) } ?: QUEUED
    }
}

/**
 * 下载任务（DownloadTask）。
 * destination 为平台不透明描述（本地路径、SAF URI、NAS 路径等），UI 不解析；
 * 同步层会剥离 destination/url/headers 等本机或敏感字段。
 */
data class DownloadTask(
    val id: String,
    val seriesId: String,
    val episodeVid: String,
    val vidIndex: Int = 0,
    val title: String = "",
    val quality: String = "auto",
    val status: DownloadStatus = DownloadStatus.QUEUED,
    val progress: Double = 0.0,
    val bytes: Long = 0L,
    val errorCode: String? = null,
    val destination: String = "",
    val attempts: Int = 0,
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L,
    val tombstone: Boolean = false,
)

/** 可同步的播放设置。 */
data class PlaybackSettings(
    val autoNext: Boolean = true,
    val defaultQuality: String = "auto",
    val volume: Float = 1f,
)

/** 可同步的下载设置（仅偏好，不含目录/代理等设备本地项）。 */
data class DownloadSettings(
    val quality: String = "auto",
)

/** 可同步的通知设置。 */
data class NotificationSettings(
    val enabled: Boolean = true,
)

/**
 * 用户设置（UserSettings）。
 * - 可同步字段：schemaVersion/locale/theme/playback/downloads/notifications（见 SettingsRules.SYNCABLE_KEYS）
 * - 设备本地字段：deviceLocal（proxy、downloadDirectory、windowBounds、closeToTray、gpuSafeMode、
 *   zoomFactor、trayEnabled），不进入同步载荷。
 */
data class UserSettings(
    val schemaVersion: Int = SettingsRules.SETTINGS_SCHEMA_VERSION,
    val locale: String = "zh-CN",
    val theme: String = "system",
    val playback: PlaybackSettings = PlaybackSettings(),
    val downloads: DownloadSettings = DownloadSettings(),
    val notifications: NotificationSettings = NotificationSettings(),
    val deviceLocal: Map<String, String> = emptyMap(),
    val metadata: Map<String, String> = emptyMap(),
)

/** 安装级设备信息（与官方账号设备标识、服务端撤销标识分离）。 */
data class DeviceInfo(
    val deviceId: String,
    val platform: String = "android",
    val osVersion: String = "",
    val appVersion: String = "",
    val buildNumber: String = "",
    val lastSeenAt: Long = 0L,
    val name: String = "",
)

/**
 * 同步变更信封（SyncChange）。
 * 与 CONTRACTS.md §4 / 架构文档 §4.2 对齐：客户端只携带 baseVersion，不携带 dataVersion（服务端分配）。
 * fields 为按实体定义的可序列化字段表（String / Number / Boolean / List / Map）。
 */
data class SyncChange(
    val protocolVersion: String = CoreVersion.SYNC_PROTOCOL_VERSION,
    val opId: String,
    val entity: String,
    val entityId: String,
    val fields: Map<String, Any?> = emptyMap(),
    val baseVersion: Int = 0,
    val updatedAt: Long = 0L,
    val deviceId: String,
    val tombstone: Boolean = false,
)
