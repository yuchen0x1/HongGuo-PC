// HongGuoCore — 共享数据模型（Swift 镜像）
// 规范字段见 docs/cross-platform-architecture.md §3.1 与 src/core/models.mjs。
// 原生移植尚未经过 conformance/ 跨语言夹具验证；归一化细节（默认值、非法值回退）以 JS 实现与夹具为准，
// 这里的 Codable 解码采用“容错读取”：类型不符/缺失字段回退默认值，不因单个字段抛错。
// 注意：本文件只依赖 Foundation，可被直接加入 iOS/tvOS App target（无需 import HongGuoCore）。

import Foundation

// MARK: - 枚举

/// 播放进度写入意图（对应共享模型 intent 字段）。
public enum PlaybackIntent: String, Codable, CaseIterable, Sendable {
    /// 播放器自动采样（定时/暂停保存）。
    case sample
    /// 用户主动拖动进度。
    case seek
    /// 显式重置进度（写入新的 resetGeneration）。
    case reset
    /// 兼容旧草案的显式写入（例如播完标记 completed）。
    case explicit
}

/// 同步实体类型（docs/cross-platform-architecture.md §4）。
public enum SyncEntity: String, Codable, CaseIterable, Sendable {
    case library
    case playbackProgress
    case resumePointer
    case watch
    case settings
    case device
    case download
}

// MARK: - JSONValue

/// 同步载荷 fields 使用的弱类型 JSON 值：保留未知可选字段，不做整对象覆盖。
public enum JSONValue: Codable, Equatable, Sendable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case array([JSONValue])
    case object([String: JSONValue])
    case null

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
            return
        }
        if let value = try? container.decode(Bool.self) {
            self = .bool(value)
            return
        }
        if let value = try? container.decode(Double.self) {
            self = .number(value)
            return
        }
        if let value = try? container.decode(String.self) {
            self = .string(value)
            return
        }
        if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
            return
        }
        if let value = try? container.decode([String: JSONValue].self) {
            self = .object(value)
            return
        }
        throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value")
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let value):
            try container.encode(value)
        case .number(let value):
            if value.isFinite {
                try container.encode(value)
            } else {
                try container.encodeNil()
            }
        case .bool(let value):
            try container.encode(value)
        case .array(let value):
            try container.encode(value)
        case .object(let value):
            try container.encode(value)
        case .null:
            try container.encodeNil()
        }
    }

    public var stringValue: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    public var doubleValue: Double? {
        if case .number(let value) = self { return value }
        return nil
    }

    public var boolValue: Bool? {
        if case .bool(let value) = self { return value }
        return nil
    }
}

// MARK: - 容错解码辅助

extension KeyedDecodingContainer {
    /// 字符串字段：接受字符串；有限数字转字符串（近似 JS toIdString / toText 的数字兼容）；其余回退 ""。
    func hgString(_ key: Key) -> String {
        if let value = try? decodeIfPresent(String.self, forKey: key) { return value }
        if let number = hgDoubleOrNil(key) {
            if number.rounded() == number && abs(number) <= 9_007_199_254_740_991 {
                return String(Int64(number))
            }
            return String(number)
        }
        return ""
    }

    func hgStringOrNil(_ key: Key) -> String? {
        if let value = try? decodeIfPresent(String.self, forKey: key) { return value }
        return nil
    }

    /// 数字字段：非有限值（NaN/Inf）回退 0。
    func hgDouble(_ key: Key) -> Double {
        return hgDoubleOrNil(key) ?? 0
    }

    func hgDoubleOrNil(_ key: Key) -> Double? {
        if let value = try? decodeIfPresent(Double.self, forKey: key), value.isFinite { return value }
        return nil
    }

    /// 整数字段：接受整数或可截断的有限浮点，其余回退 0；避免 Int(Double) 溢出陷阱。
    func hgInt(_ key: Key) -> Int {
        if let value = try? decodeIfPresent(Int.self, forKey: key) { return value }
        if let d = hgDoubleOrNil(key) {
            let t = d.rounded(.towardZero)
            if t >= -9_007_199_254_740_991 && t <= 9_007_199_254_740_991 {
                return Int(t)
            }
        }
        return 0
    }

    func hgIntOrNil(_ key: Key) -> Int? {
        if let value = try? decodeIfPresent(Int.self, forKey: key) { return value }
        if let d = hgDoubleOrNil(key) {
            let t = d.rounded(.towardZero)
            if t >= -9_007_199_254_740_991 && t <= 9_007_199_254_740_991 {
                return Int(t)
            }
        }
        return nil
    }

    /// 布尔字段：接受 Bool；数字 0/非 0 视作 false/true；其余回退 false。
    func hgBool(_ key: Key) -> Bool {
        return hgBoolOrNil(key) ?? false
    }

    func hgBoolOrNil(_ key: Key) -> Bool? {
        if let value = try? decodeIfPresent(Bool.self, forKey: key) { return value }
        if let n = hgDoubleOrNil(key) { return n != 0 }
        return nil
    }

    /// 字符串数组：对齐 JS uniqueIds（去首尾空白、去空串、按首次出现顺序去重）。
    func hgStringArray(_ key: Key) -> [String] {
        guard let value = try? decodeIfPresent([String].self, forKey: key) else { return [] }
        var output: [String] = []
        for item in value {
            let trimmed = item.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty && !output.contains(trimmed) {
                output.append(trimmed)
            }
        }
        return output
    }

    /// 时间戳（毫秒）：有限非负数原样保留并夹到 8.64e15，其它回退 0（对齐 JS toTimestamp）。
    func hgTimestamp(_ key: Key) -> Double {
        let value = hgDouble(key)
        if value <= 0 { return 0 }
        return min(value, 8.64e15)
    }

    /// 非负数值（秒/字节等）：负数回退 0（对齐 JS toNonNegativeNumber）。
    func hgNonNegativeDouble(_ key: Key) -> Double {
        return max(0, hgDouble(key))
    }

    /// 非负整数并夹到 [0, max]（对齐 JS toInteger 默认非负）。
    func hgClampedInt(_ key: Key, max upper: Int) -> Int {
        return min(max(0, hgInt(key)), upper)
    }
}

// MARK: - Series

public struct Series: Codable, Equatable, Hashable, Identifiable, Sendable {
    public var seriesId: String
    public var title: String
    public var coverUrl: String
    public var summary: String
    public var totalEpisodes: Int
    public var sourceIds: [String]
    public var updatedAt: Double

    public var id: String { seriesId }

    public init(
        seriesId: String,
        title: String = "",
        coverUrl: String = "",
        summary: String = "",
        totalEpisodes: Int = 0,
        sourceIds: [String] = [],
        updatedAt: Double = 0
    ) {
        self.seriesId = seriesId
        self.title = title
        self.coverUrl = coverUrl
        self.summary = summary
        self.totalEpisodes = totalEpisodes
        self.sourceIds = sourceIds
        self.updatedAt = updatedAt
    }

    enum CodingKeys: String, CodingKey {
        case seriesId, title, coverUrl, summary, totalEpisodes, sourceIds, updatedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        seriesId = c.hgString(.seriesId)
        title = c.hgString(.title)
        coverUrl = c.hgString(.coverUrl)
        summary = c.hgString(.summary)
        totalEpisodes = c.hgClampedInt(.totalEpisodes, max: 10_000_000)
        sourceIds = c.hgStringArray(.sourceIds)
        updatedAt = c.hgTimestamp(.updatedAt)
    }
}

// MARK: - Episode

public struct Episode: Codable, Equatable, Hashable, Identifiable, Sendable {
    public var seriesId: String
    public var vid: String
    public var vidIndex: Int
    public var title: String
    public var durationSec: Double
    public var access: String
    public var sourceId: String

    /// 分集唯一键为 (seriesId, vid)。
    public var id: String { "\(seriesId):\(vid)" }

    public init(
        seriesId: String,
        vid: String,
        vidIndex: Int = 0,
        title: String = "",
        durationSec: Double = 0,
        access: String = "unknown",
        sourceId: String = ""
    ) {
        self.seriesId = seriesId
        self.vid = vid
        self.vidIndex = vidIndex
        self.title = title
        self.durationSec = durationSec
        self.access = access
        self.sourceId = sourceId
    }

    enum CodingKeys: String, CodingKey {
        case seriesId, vid, vidIndex, title, durationSec, access, sourceId
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        seriesId = c.hgString(.seriesId)
        vid = c.hgString(.vid)
        vidIndex = c.hgClampedInt(.vidIndex, max: 10_000_000)
        title = c.hgString(.title)
        durationSec = c.hgNonNegativeDouble(.durationSec)
        let rawAccess = c.hgString(.access).lowercased()
        access = rawAccess.isEmpty ? "unknown" : rawAccess
        sourceId = c.hgString(.sourceId)
    }
}

// MARK: - LibraryItem

public struct LibraryItem: Codable, Equatable, Hashable, Identifiable, Sendable {
    public var seriesId: String
    public var title: String
    public var coverUrl: String
    public var favorite: Bool
    public var followed: Bool
    public var managed: Bool
    public var tombstone: Bool
    public var updatedAt: Double

    public var id: String { seriesId }

    public init(
        seriesId: String,
        title: String = "",
        coverUrl: String = "",
        favorite: Bool = false,
        followed: Bool = false,
        managed: Bool = false,
        tombstone: Bool = false,
        updatedAt: Double = 0
    ) {
        self.seriesId = seriesId
        self.title = title
        self.coverUrl = coverUrl
        self.favorite = favorite
        self.followed = followed
        self.managed = managed
        self.tombstone = tombstone
        self.updatedAt = updatedAt
    }

    enum CodingKeys: String, CodingKey {
        case seriesId, title, coverUrl, favorite, followed, managed, tombstone, updatedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        seriesId = c.hgString(.seriesId)
        title = c.hgString(.title)
        coverUrl = c.hgString(.coverUrl)
        favorite = c.hgBool(.favorite)
        followed = c.hgBool(.followed)
        managed = c.hgBool(.managed)
        tombstone = c.hgBool(.tombstone)
        updatedAt = c.hgTimestamp(.updatedAt)
    }

    /// 与 src/core/library.mjs 的 isActiveLibraryItem 对齐。
    public var isActive: Bool { !tombstone }
}

// MARK: - PlaybackProgress

public struct PlaybackProgress: Codable, Equatable, Hashable, Identifiable, Sendable {
    public var seriesId: String
    public var vid: String
    public var vidIndex: Int
    public var positionSec: Double
    public var durationSec: Double
    public var completed: Bool
    public var intent: PlaybackIntent
    public var resetGeneration: Int
    public var updatedAt: Double
    public var updatedBy: String

    /// 同步实体 ID 与 episodeKey 相同：series:<sid>:episode:<vid>。
    public var id: String { EntityIds.progressEntityId(seriesId: seriesId, vid: vid) }

    public init(
        seriesId: String,
        vid: String,
        vidIndex: Int = 0,
        positionSec: Double = 0,
        durationSec: Double = 0,
        completed: Bool = false,
        intent: PlaybackIntent = .sample,
        resetGeneration: Int = 0,
        updatedAt: Double = 0,
        updatedBy: String = ""
    ) {
        self.seriesId = seriesId
        self.vid = vid
        self.vidIndex = vidIndex
        self.positionSec = positionSec
        self.durationSec = durationSec
        self.completed = completed
        self.intent = intent
        self.resetGeneration = resetGeneration
        self.updatedAt = updatedAt
        self.updatedBy = updatedBy
    }

    enum CodingKeys: String, CodingKey {
        case seriesId, vid, vidIndex, positionSec, durationSec, completed, intent, resetGeneration, updatedAt, updatedBy
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        seriesId = c.hgString(.seriesId)
        vid = c.hgString(.vid)
        vidIndex = c.hgClampedInt(.vidIndex, max: 10_000_000)
        positionSec = c.hgNonNegativeDouble(.positionSec)
        durationSec = c.hgNonNegativeDouble(.durationSec)
        completed = c.hgBool(.completed)
        let rawIntent = c.hgString(.intent).lowercased()
        intent = PlaybackIntent(rawValue: rawIntent) ?? .sample
        resetGeneration = c.hgClampedInt(.resetGeneration, max: 1_000_000_000)
        updatedAt = c.hgTimestamp(.updatedAt)
        updatedBy = c.hgString(.updatedBy)
    }
}

// MARK: - WatchHistoryEntry

/// 观看历史条目：progress 为 PlaybackProgress 对象（对齐 JS normalizeWatchHistoryEntry），不是秒数 Double。
public struct WatchHistoryEntry: Codable, Equatable, Sendable {
    public var seriesId: String
    public var lastVid: String
    public var lastVidIndex: Int
    public var lastPlayedAt: Double
    public var progress: PlaybackProgress
    public var source: String

    public init(
        seriesId: String,
        lastVid: String = "",
        lastVidIndex: Int = 0,
        lastPlayedAt: Double = 0,
        progress: PlaybackProgress = PlaybackProgress(),
        source: String = "local"
    ) {
        self.seriesId = seriesId
        self.lastVid = lastVid
        self.lastVidIndex = lastVidIndex
        self.lastPlayedAt = lastPlayedAt
        self.progress = progress
        self.source = source
    }

    enum CodingKeys: String, CodingKey {
        case seriesId, lastVid, lastVidIndex, lastPlayedAt, progress, source
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        seriesId = c.hgString(.seriesId)
        lastVid = c.hgString(.lastVid)
        lastVidIndex = c.hgClampedInt(.lastVidIndex, max: 10_000_000)
        lastPlayedAt = c.hgTimestamp(.lastPlayedAt)
        progress = (try? c.decodeIfPresent(PlaybackProgress.self, forKey: .progress)) ?? PlaybackProgress()
        let rawSource = c.hgString(.source).lowercased()
        source = rawSource.isEmpty ? "local" : rawSource
    }
}

// MARK: - DownloadTask

/// 下载字节统计（对齐 JS normalizeDownloadTask.bytes = { received, total }）。
public struct DownloadBytes: Codable, Equatable, Hashable, Sendable {
    public var received: Double
    public var total: Double

    public init(received: Double = 0, total: Double = 0) {
        let safeReceived = received.isFinite ? max(0, received) : 0
        let safeTotal = total.isFinite ? max(0, total) : 0
        let resolvedTotal = safeTotal == 0 && safeReceived > 0 ? safeReceived : safeTotal
        self.total = resolvedTotal
        self.received = resolvedTotal > 0 ? min(safeReceived, resolvedTotal) : safeReceived
    }

    enum CodingKeys: String, CodingKey {
        case received, total
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let received = c.hgNonNegativeDouble(.received)
        let total = c.hgNonNegativeDouble(.total)
        self.init(received: received, total: total)
    }
}

/// 下载状态归一化（对齐 JS DOWNLOAD_STATUSES 与 DOWNLOAD_STATUS_ALIASES）。
public enum DownloadStatus {
    public static let values: Set<String> = ["pending", "downloading", "paused", "completed", "failed", "cancelled"]
    public static let aliases: [String: String] = [
        "queued": "pending", "waiting": "pending",
        "active": "downloading", "running": "downloading",
        "stopped": "paused",
        "done": "completed", "success": "completed", "complete": "completed",
        "error": "failed", "canceled": "cancelled",
    ]

    public static func normalize(_ raw: String?) -> String {
        guard let raw else { return "pending" }
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if text.isEmpty { return "pending" }
        if values.contains(text) { return text }
        return aliases[text] ?? "pending"
    }
}

public struct DownloadTask: Codable, Equatable, Hashable, Identifiable, Sendable {
    public var id: String
    public var seriesId: String
    public var episodeVid: String
    public var vidIndex: Int
    public var title: String
    public var quality: String
    public var status: String
    public var progress: Double
    public var bytes: DownloadBytes
    public var errorCode: String
    /// 平台不透明描述（本地路径、SAF URI、NAS 路径等）；仅本机使用，不进入同步载荷。
    public var destination: String
    public var attempts: Int
    public var createdAt: Double
    public var updatedAt: Double
    public var tombstone: Bool

    public init(
        id: String,
        seriesId: String = "",
        episodeVid: String = "",
        vidIndex: Int = 0,
        title: String = "",
        quality: String = "auto",
        status: String = "pending",
        progress: Double = 0,
        bytes: DownloadBytes = DownloadBytes(),
        errorCode: String = "",
        destination: String = "",
        attempts: Int = 0,
        createdAt: Double = 0,
        updatedAt: Double = 0,
        tombstone: Bool = false
    ) {
        self.id = id
        self.seriesId = seriesId
        self.episodeVid = episodeVid
        self.vidIndex = vidIndex
        self.title = title
        self.quality = quality
        self.status = DownloadStatus.normalize(status)
        let safeProgress = progress.isFinite ? min(100, max(0, progress)) : 0
        self.progress = (safeProgress * 100).rounded() / 100
        self.bytes = bytes
        self.errorCode = errorCode
        self.destination = destination
        self.attempts = attempts
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.tombstone = tombstone
    }

    enum CodingKeys: String, CodingKey {
        case id, seriesId, episodeVid, vidIndex, title, quality, status, progress, bytes, errorCode, destination, attempts, createdAt, updatedAt, tombstone
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = c.hgString(.id)
        seriesId = c.hgString(.seriesId)
        episodeVid = c.hgString(.episodeVid)
        vidIndex = c.hgClampedInt(.vidIndex, max: 10_000_000)
        title = c.hgString(.title)
        quality = SettingsRules.normalizeQuality(c.hgStringOrNil(.quality)) ?? "auto"
        status = DownloadStatus.normalize(c.hgStringOrNil(.status))
        let rawProgress = min(100, c.hgNonNegativeDouble(.progress))
        progress = (rawProgress * 100).rounded() / 100
        bytes = (try? c.decodeIfPresent(DownloadBytes.self, forKey: .bytes)) ?? DownloadBytes()
        errorCode = c.hgString(.errorCode)
        destination = c.hgString(.destination)
        attempts = c.hgClampedInt(.attempts, max: 1000)
        createdAt = c.hgTimestamp(.createdAt)
        updatedAt = c.hgTimestamp(.updatedAt)
        tombstone = c.hgBool(.tombstone)
    }
}

// MARK: - UserSettings

public struct PlaybackSettings: Codable, Equatable, Hashable, Sendable {
    public var autoNext: Bool
    public var defaultQuality: String
    public var volume: Double

    public init(autoNext: Bool = true, defaultQuality: String = "auto", volume: Double = 1) {
        self.autoNext = autoNext
        self.defaultQuality = defaultQuality
        self.volume = volume
    }

    enum CodingKeys: String, CodingKey {
        case autoNext, defaultQuality, volume
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        autoNext = c.hgBoolOrNil(.autoNext) ?? true
        // 对齐 JS normalizeQuality / normalizeVolume：非法值回退默认；质量小写化；音量保留 3 位小数。
        defaultQuality = SettingsRules.normalizeQuality(c.hgStringOrNil(.defaultQuality)) ?? "auto"
        volume = SettingsRules.normalizeVolume(c.hgDoubleOrNil(.volume)) ?? 1
    }
}

public struct DownloadSettings: Codable, Equatable, Hashable, Sendable {
    public var quality: String

    public init(quality: String = "auto") {
        self.quality = quality
    }

    enum CodingKeys: String, CodingKey {
        case quality
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        quality = SettingsRules.normalizeQuality(c.hgStringOrNil(.quality)) ?? "auto"
    }
}

public struct NotificationSettings: Codable, Equatable, Hashable, Sendable {
    public var enabled: Bool

    public init(enabled: Bool = true) {
        self.enabled = enabled
    }

    enum CodingKeys: String, CodingKey {
        case enabled
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        enabled = c.hgBoolOrNil(.enabled) ?? true
    }
}

/// 用户设置（仅包含共享/可同步字段的模型）。
/// 设备本地设置（proxy、downloadDirectory、windowBounds、closeToTray、gpuSafeMode、zoomFactor、trayEnabled）
/// 不进入此模型，也不进入同步载荷；清单见 SettingsRules.deviceLocalSettingKeys。
public struct UserSettings: Codable, Equatable, Hashable, Sendable {
    public var schemaVersion: Int
    public var locale: String
    public var theme: String
    public var playback: PlaybackSettings
    public var downloads: DownloadSettings
    public var notifications: NotificationSettings

    public init(
        schemaVersion: Int = SettingsRules.schemaVersion,
        locale: String = "zh-CN",
        theme: String = "system",
        playback: PlaybackSettings = PlaybackSettings(),
        downloads: DownloadSettings = DownloadSettings(),
        notifications: NotificationSettings = NotificationSettings()
    ) {
        self.schemaVersion = schemaVersion
        self.locale = locale
        self.theme = theme
        self.playback = playback
        self.downloads = downloads
        self.notifications = notifications
    }

    enum CodingKeys: String, CodingKey {
        case schemaVersion, locale, theme, playback, downloads, notifications
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        schemaVersion = SettingsRules.schemaVersion
        // 对齐 JS migrateSettings：非法 locale/theme 回退默认，质量/音量归一化（旧 schema 的扁平别名与 metadata 保留不在 Swift 镜像范围）。
        locale = SettingsRules.normalizeLocale(c.hgStringOrNil(.locale)) ?? "zh-CN"
        theme = SettingsRules.normalizeTheme(c.hgStringOrNil(.theme)) ?? "system"
        if let value = try? c.decodeIfPresent(PlaybackSettings.self, forKey: .playback) {
            playback = value
        } else {
            playback = PlaybackSettings()
        }
        if let value = try? c.decodeIfPresent(DownloadSettings.self, forKey: .downloads) {
            downloads = value
        } else {
            downloads = DownloadSettings()
        }
        if let value = try? c.decodeIfPresent(NotificationSettings.self, forKey: .notifications) {
            notifications = value
        } else {
            notifications = NotificationSettings()
        }
    }
}

// MARK: - DeviceInfo

public struct DeviceInfo: Codable, Equatable, Hashable, Identifiable, Sendable {
    public var deviceId: String
    public var platform: String
    public var osVersion: String
    public var appVersion: String
    public var buildNumber: String
    public var lastSeenAt: Double
    public var name: String

    public var id: String { deviceId }

    public init(
        deviceId: String,
        platform: String = "ios",
        osVersion: String = "",
        appVersion: String = "",
        buildNumber: String = "",
        lastSeenAt: Double = 0,
        name: String = ""
    ) {
        self.deviceId = deviceId
        self.platform = platform
        self.osVersion = osVersion
        self.appVersion = appVersion
        self.buildNumber = buildNumber
        self.lastSeenAt = lastSeenAt
        self.name = name
    }

    enum CodingKeys: String, CodingKey {
        case deviceId, platform, osVersion, appVersion, buildNumber, lastSeenAt, name
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        deviceId = c.hgString(.deviceId)
        platform = c.hgString(.platform)
        osVersion = c.hgString(.osVersion)
        appVersion = c.hgString(.appVersion)
        buildNumber = c.hgString(.buildNumber)
        lastSeenAt = c.hgTimestamp(.lastSeenAt)
        name = c.hgString(.name)
    }
}

// MARK: - SyncChange

/// 增量同步最小单元（CONTRACTS §4）。
/// 客户端推送时 dataVersion 为 nil；dataVersion 由服务端在接收并改变状态后分配，客户端不得预占。
public struct SyncChange: Codable, Equatable, Sendable {
    public var protocolVersion: String
    public var opId: String
    public var entity: String
    public var entityId: String
    public var fields: [String: JSONValue]
    public var baseVersion: Int
    public var dataVersion: Int?
    public var updatedAt: Double
    public var deviceId: String
    public var tombstone: Bool

    public init(
        protocolVersion: String = "1.0",
        opId: String,
        entity: SyncEntity,
        entityId: String,
        fields: [String: JSONValue] = [:],
        baseVersion: Int = 0,
        dataVersion: Int? = nil,
        updatedAt: Double = 0,
        deviceId: String = "",
        tombstone: Bool = false
    ) {
        self.protocolVersion = protocolVersion
        self.opId = opId
        self.entity = entity.rawValue
        self.entityId = entityId
        self.fields = fields
        self.baseVersion = max(0, baseVersion)
        self.dataVersion = dataVersion
        self.updatedAt = updatedAt
        self.deviceId = deviceId
        self.tombstone = tombstone
    }

    enum CodingKeys: String, CodingKey {
        case protocolVersion, opId, entity, entityId, fields, baseVersion, dataVersion, updatedAt, deviceId, tombstone
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        protocolVersion = c.hgStringOrNil(.protocolVersion) ?? "1.0"
        opId = c.hgString(.opId)
        entity = c.hgString(.entity)
        entityId = c.hgString(.entityId)
        fields = (try? c.decodeIfPresent([String: JSONValue].self, forKey: .fields)) ?? [:]
        baseVersion = max(0, c.hgInt(.baseVersion))
        dataVersion = c.hgIntOrNil(.dataVersion)
        updatedAt = c.hgDouble(.updatedAt)
        deviceId = c.hgString(.deviceId)
        tombstone = c.hgBool(.tombstone)
    }

    public var typedEntity: SyncEntity? { SyncEntity(rawValue: entity) }
}
