// HongGuoCore — 设置规则（默认值 / 白名单 / 归一化 / 补丁应用 / 可同步投影）
// 对齐 src/core/settings.mjs（CONTRACTS §1）：
//   SETTINGS_SCHEMA_VERSION、DEFAULT_SETTINGS、SYNCABLE_SETTING_KEYS、DEVICE_LOCAL_SETTING_KEYS、
//   normalizeLocale / normalizeTheme / normalizeQuality / normalizeVolume、
//   validateSettingsPatch、applySettingsPatch、pickSyncableSettings（嵌套）、flattenSyncableSettings（点分扁平键）。
// 原生移植尚未运行跨语言夹具；白名单键为锁定契约，不得在原生侧自行增删。

import Foundation

/// 由调用方构造的设置补丁：只包含可同步白名单字段。
/// 设备本地字段（见 SettingsRules.deviceLocalSettingKeys）不在补丁模型中，传入也会被忽略。
public struct SettingsPatch: Equatable, Sendable {
    public var locale: String?
    public var theme: String?
    public var playback: PlaybackPatch?
    public var downloads: DownloadsPatch?
    public var notifications: NotificationsPatch?

    public init(
        locale: String? = nil,
        theme: String? = nil,
        playback: PlaybackPatch? = nil,
        downloads: DownloadsPatch? = nil,
        notifications: NotificationsPatch? = nil
    ) {
        self.locale = locale
        self.theme = theme
        self.playback = playback
        self.downloads = downloads
        self.notifications = notifications
    }
}

public struct PlaybackPatch: Equatable, Sendable {
    public var autoNext: Bool?
    public var defaultQuality: String?
    public var volume: Double?

    public init(autoNext: Bool? = nil, defaultQuality: String? = nil, volume: Double? = nil) {
        self.autoNext = autoNext
        self.defaultQuality = defaultQuality
        self.volume = volume
    }
}

public struct DownloadsPatch: Equatable, Sendable {
    public var quality: String?

    public init(quality: String? = nil) {
        self.quality = quality
    }
}

public struct NotificationsPatch: Equatable, Sendable {
    public var enabled: Bool?

    public init(enabled: Bool? = nil) {
        self.enabled = enabled
    }
}

/// 可同步设置的嵌套投影（与 `pickSyncableSettings` 同形）：只含白名单字段，设备本地字段不进入。
public struct SyncableSettings: Codable, Equatable, Hashable, Sendable {
    public var locale: String
    public var theme: String
    public var playback: PlaybackSettings
    public var downloads: DownloadSettings
    public var notifications: NotificationSettings

    public init(
        locale: String = "zh-CN",
        theme: String = "system",
        playback: PlaybackSettings = PlaybackSettings(),
        downloads: DownloadSettings = DownloadSettings(),
        notifications: NotificationSettings = NotificationSettings()
    ) {
        self.locale = locale
        self.theme = theme
        self.playback = playback
        self.downloads = downloads
        self.notifications = notifications
    }
}

/// 可同步设置的点分扁平表示（与 `flattenSyncableSettings` 同形），用于同步载荷逐字段合并。
public struct SyncableSettingsFlat: Codable, Equatable, Sendable {
    public var locale: String
    public var theme: String
    public var playbackAutoNext: Bool
    public var playbackDefaultQuality: String
    public var playbackVolume: Double
    public var downloadsQuality: String
    public var notificationsEnabled: Bool

    public init(
        locale: String = "zh-CN",
        theme: String = "system",
        playbackAutoNext: Bool = true,
        playbackDefaultQuality: String = "auto",
        playbackVolume: Double = 1,
        downloadsQuality: String = "auto",
        notificationsEnabled: Bool = true
    ) {
        self.locale = locale
        self.theme = theme
        self.playbackAutoNext = playbackAutoNext
        self.playbackDefaultQuality = playbackDefaultQuality
        self.playbackVolume = playbackVolume
        self.downloadsQuality = downloadsQuality
        self.notificationsEnabled = notificationsEnabled
    }

    enum CodingKeys: String, CodingKey {
        case locale
        case theme
        case playbackAutoNext = "playback.autoNext"
        case playbackDefaultQuality = "playback.defaultQuality"
        case playbackVolume = "playback.volume"
        case downloadsQuality = "downloads.quality"
        case notificationsEnabled = "notifications.enabled"
    }
}

public enum SettingsRules {
    public static let schemaVersion: Int = 1

    /// 可同步设置白名单（与 CONTRACTS §1 SYNCABLE_SETTING_KEYS 一致，顺序即扁平输出顺序）。
    public static let syncableSettingKeys: [String] = [
        "locale",
        "theme",
        "playback.autoNext",
        "playback.defaultQuality",
        "playback.volume",
        "downloads.quality",
        "notifications.enabled",
    ]

    /// 设备本地设置键（不同步；原生端各自保存，不进入本模型的任何同步载荷）。
    public static let deviceLocalSettingKeys: [String] = [
        "proxy",
        "downloadDirectory",
        "windowBounds",
        "closeToTray",
        "gpuSafeMode",
        "zoomFactor",
        "trayEnabled",
        "deviceLocal",
    ]

    public static let allowedThemes: [String] = ["system", "light", "dark"]
    public static let allowedQualities: [String] = ["auto", "1080p", "720p", "480p", "360p"]
    public static let volumeRange: ClosedRange<Double> = 0...1

    /// 默认设置（对应 JS DEFAULT_SETTINGS，schemaVersion 1）。
    public static var defaultSettings: UserSettings {
        return UserSettings(
            schemaVersion: schemaVersion,
            locale: "zh-CN",
            theme: "system",
            playback: PlaybackSettings(autoNext: true, defaultQuality: "auto", volume: 1),
            downloads: DownloadSettings(quality: "auto"),
            notifications: NotificationSettings(enabled: true)
        )
    }

    // MARK: 归一化（对齐 JS normalize*：无效返回 nil）

    /// 归一化 BCP-47 风格 locale（如 "zh-cn"/"zh_cn" → "zh-CN"）；无效返回 nil。
    public static func normalizeLocale(_ value: String?) -> String? {
        guard let value else { return nil }
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "_", with: "-")
        if text.isEmpty || text.count > 35 { return nil }
        let parts = text.split(separator: "-", omittingEmptySubsequences: false).map(String.init)
        guard let language = parts.first?.lowercased(), isAlphabetic(language, minLength: 2, maxLength: 3) else { return nil }
        var normalized: [String] = [language]
        for (index, part) in parts.dropFirst().enumerated() {
            guard part.count >= 2, part.count <= 8, isAlphanumeric(part) else { return nil }
            if index == 0 && part.count == 2 && isAlphabetic(part, minLength: 2, maxLength: 2) {
                normalized.append(part.uppercased())
            } else if index == 0 && part.count == 4 && isAlphabetic(part, minLength: 4, maxLength: 4) {
                normalized.append(String(part.prefix(1)).uppercased() + String(part.dropFirst()).lowercased())
            } else {
                normalized.append(part.uppercased())
            }
        }
        let joined = normalized.joined(separator: "-")
        // 对齐 JS normalizeLocale：校验正则作用于小写串；Swift 正则默认大小写敏感，
        // 直接用 joined 会让 "zh-CN"/"en-US" 等合法 BCP-47 标签被误判为 nil。
        let pattern = "^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$"
        guard joined.lowercased().range(of: pattern, options: .regularExpression) != nil else { return nil }
        return joined
    }

    /// 归一化主题（去空白、小写）；无效返回 nil。
    public static func normalizeTheme(_ value: String?) -> String? {
        guard let value else { return nil }
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return allowedThemes.contains(text) ? text : nil
    }

    /// 归一化清晰度（如 "720P" → "720p"）；无效返回 nil。
    public static func normalizeQuality(_ value: String?) -> String? {
        guard let value else { return nil }
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return allowedQualities.contains(text) ? text : nil
    }

    /// 归一化音量：必须是 [0, 1] 内的有限数字，保留 3 位小数；无效返回 nil。
    public static func normalizeVolume(_ value: Double?) -> Double? {
        guard let value, value.isFinite, volumeRange.contains(value) else { return nil }
        return (value * 1000).rounded() / 1000
    }

    public static func isValidLocale(_ value: String) -> Bool {
        return normalizeLocale(value) != nil
    }

    public static func isValidTheme(_ value: String) -> Bool {
        return normalizeTheme(value) != nil
    }

    public static func isValidQuality(_ value: String) -> Bool {
        return normalizeQuality(value) != nil
    }

    public static func isValidVolume(_ value: Double) -> Bool {
        return normalizeVolume(value) != nil
    }

    private static func isAlphabetic(_ text: String, minLength: Int, maxLength: Int) -> Bool {
        guard text.count >= minLength, text.count <= maxLength else { return false }
        return text.unicodeScalars.allSatisfy { ($0.value >= 65 && $0.value <= 90) || ($0.value >= 97 && $0.value <= 122) }
    }

    private static func isAlphanumeric(_ text: String) -> Bool {
        return text.unicodeScalars.allSatisfy { scalar in
            (scalar.value >= 48 && scalar.value <= 57)
                || (scalar.value >= 65 && scalar.value <= 90)
                || (scalar.value >= 97 && scalar.value <= 122)
        }
    }

    // MARK: 校验

    /// 返回校验错误列表（空数组表示合法）。对应 JS validateSettingsPatch（只校验可同步白名单字段）。
    public static func validate(_ patch: SettingsPatch) -> [String] {
        var errors: [String] = []
        if let locale = patch.locale, normalizeLocale(locale) == nil {
            errors.append("locale: invalid value")
        }
        if let theme = patch.theme, normalizeTheme(theme) == nil {
            errors.append("theme: invalid value")
        }
        if let playback = patch.playback {
            if let quality = playback.defaultQuality, normalizeQuality(quality) == nil {
                errors.append("playback.defaultQuality: invalid value")
            }
            if let volume = playback.volume, normalizeVolume(volume) == nil {
                errors.append("playback.volume: invalid value")
            }
        }
        if let downloads = patch.downloads, let quality = downloads.quality, normalizeQuality(quality) == nil {
            errors.append("downloads.quality: invalid value")
        }
        return errors
    }

    // MARK: 归一化（完整设置）

    /// 将任意来源的设置修正为合法值；不修改入参。对应 JS migrateSettings 的当前 schema 部分。
    public static func normalize(_ raw: UserSettings) -> UserSettings {
        var next = raw
        next.schemaVersion = schemaVersion
        next.locale = normalizeLocale(raw.locale) ?? "zh-CN"
        next.theme = normalizeTheme(raw.theme) ?? "system"
        next.playback.defaultQuality = normalizeQuality(raw.playback.defaultQuality) ?? "auto"
        next.playback.volume = normalizeVolume(raw.playback.volume) ?? 1
        next.downloads.quality = normalizeQuality(raw.downloads.quality) ?? "auto"
        return next
    }

    // MARK: 补丁应用

    /// 只应用白名单内且合法的字段（写入归一化后的值）；非法字段保持当前值；不修改入参。
    public static func applyPatch(current: UserSettings, patch: SettingsPatch) -> UserSettings {
        var next = current
        if let locale = normalizeLocale(patch.locale) {
            next.locale = locale
        }
        if let theme = normalizeTheme(patch.theme) {
            next.theme = theme
        }
        if let playback = patch.playback {
            if let autoNext = playback.autoNext {
                next.playback.autoNext = autoNext
            }
            if let quality = normalizeQuality(playback.defaultQuality) {
                next.playback.defaultQuality = quality
            }
            if let volume = normalizeVolume(playback.volume) {
                next.playback.volume = volume
            }
        }
        if let downloads = patch.downloads, let quality = normalizeQuality(downloads.quality) {
            next.downloads.quality = quality
        }
        if let notifications = patch.notifications, let enabled = notifications.enabled {
            next.notifications.enabled = enabled
        }
        next.schemaVersion = schemaVersion
        return next
    }

    // MARK: 可同步投影

    /// 仅保留可同步白名单字段的嵌套新对象（对应 JS pickSyncableSettings）。
    public static func pickSyncable(_ settings: UserSettings) -> SyncableSettings {
        return SyncableSettings(
            locale: settings.locale,
            theme: settings.theme,
            playback: settings.playback,
            downloads: settings.downloads,
            notifications: settings.notifications
        )
    }

    /// 可同步设置的点分扁平键表示（对应 JS flattenSyncableSettings），便于同步载荷逐字段合并。
    public static func flattenSyncable(_ settings: UserSettings) -> SyncableSettingsFlat {
        return SyncableSettingsFlat(
            locale: settings.locale,
            theme: settings.theme,
            playbackAutoNext: settings.playback.autoNext,
            playbackDefaultQuality: settings.playback.defaultQuality,
            playbackVolume: settings.playback.volume,
            downloadsQuality: settings.downloads.quality,
            notificationsEnabled: settings.notifications.enabled
        )
    }
}
