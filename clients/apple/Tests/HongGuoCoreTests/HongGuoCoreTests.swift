// HongGuoCoreTests — XCTest 用例（Swift Package 测试目标）
// 状态：未运行。当前 Windows 环境没有 Swift 工具链；需在 macOS 上执行 `swift test`（或在 Xcode 中运行）。
// 这些用例是“规则镜像自检”，不替代 conformance/ 中 JS 与原生端的跨语言一致性夹具。

import XCTest
@testable import HongGuoCore

final class HongGuoCoreTests: XCTestCase {

    // MARK: EntityIds

    func testEntityIdFormats() {
        XCTAssertEqual(EntityIds.episodeKey(seriesId: "s1", vid: "v9"), "series:s1:episode:v9")
        XCTAssertEqual(EntityIds.progressEntityId(seriesId: "s1", vid: "v9"), "series:s1:episode:v9")
        XCTAssertEqual(EntityIds.resumePointerEntityId(seriesId: "s1"), "series:s1:resume")
        XCTAssertEqual(EntityIds.libraryEntityId(seriesId: "s1"), "library:s1")
        XCTAssertEqual(EntityIds.watchEntityId(seriesId: "s1", vid: "v9"), "watch:s1:v9")
        XCTAssertEqual(EntityIds.settingsEntityId, "settings:user")
        XCTAssertEqual(EntityIds.deviceEntityId(deviceId: "d1"), "device:d1")
        XCTAssertEqual(EntityIds.downloadEntityId(ownerDeviceId: "d1", taskId: "t1"), "download:d1:t1")
    }

    // MARK: Models（容错解码）

    func testLenientDecodingFallsBackToDefaults() throws {
        let json = #"{"seriesId":123,"title":"测试","totalEpisodes":"bad","sourceIds":null,"updatedAt":null}"#
        let series = try JSONDecoder().decode(Series.self, from: Data(json.utf8))
        // 近似 JS toIdString：有限数字 ID 转字符串（如 123 → "123"）。
        XCTAssertEqual(series.seriesId, "123")
        XCTAssertEqual(series.title, "测试")
        XCTAssertEqual(series.totalEpisodes, 0)
        XCTAssertEqual(series.sourceIds, [])
        XCTAssertEqual(series.updatedAt, 0)
    }

    func testProgressDecodingDefaultsIntentToSample() throws {
        let json = #"{"seriesId":"s1","vid":"v1","positionSec":12.5,"intent":"unknown"}"#
        let progress = try JSONDecoder().decode(PlaybackProgress.self, from: Data(json.utf8))
        XCTAssertEqual(progress.intent, .sample)
        XCTAssertEqual(progress.resetGeneration, 0)
        XCTAssertEqual(progress.completed, false)
        XCTAssertEqual(progress.positionSec, 12.5)
        XCTAssertEqual(progress.id, "series:s1:episode:v1")
    }

    func testSettingsDecodingFillsNestedDefaults() throws {
        let json = #"{"theme":"dark","playback":{"autoNext":false}}"#
        let settings = try JSONDecoder().decode(UserSettings.self, from: Data(json.utf8))
        XCTAssertEqual(settings.schemaVersion, 1)
        XCTAssertEqual(settings.locale, "zh-CN")
        XCTAssertEqual(settings.theme, "dark")
        XCTAssertEqual(settings.playback.autoNext, false)
        XCTAssertEqual(settings.playback.defaultQuality, "auto")
        XCTAssertEqual(settings.playback.volume, 1)
        XCTAssertEqual(settings.downloads.quality, "auto")
        XCTAssertEqual(settings.notifications.enabled, true)
    }

    // MARK: SettingsRules

    func testDefaultSettingsMatchContract() {
        let settings = SettingsRules.defaultSettings
        XCTAssertEqual(settings.schemaVersion, 1)
        XCTAssertEqual(settings.locale, "zh-CN")
        XCTAssertEqual(settings.theme, "system")
        XCTAssertTrue(settings.playback.autoNext)
        XCTAssertEqual(settings.playback.defaultQuality, "auto")
        XCTAssertEqual(settings.playback.volume, 1)
        XCTAssertEqual(settings.downloads.quality, "auto")
        XCTAssertTrue(settings.notifications.enabled)
    }

    func testWhitelistKeysMatchContract() {
        XCTAssertEqual(SettingsRules.syncableSettingKeys, [
            "locale", "theme", "playback.autoNext", "playback.defaultQuality",
            "playback.volume", "downloads.quality", "notifications.enabled",
        ])
        XCTAssertEqual(SettingsRules.deviceLocalSettingKeys, [
            "proxy", "downloadDirectory", "windowBounds", "closeToTray",
            "gpuSafeMode", "zoomFactor", "trayEnabled", "deviceLocal",
        ])
    }

    func testApplyPatchOnlyAppliesValidWhitelistedFields() {
        let current = SettingsRules.defaultSettings
        let patch = SettingsPatch(
            locale: "en-us", // 归一化为 en-US（对齐 JS normalizeLocale）
            theme: "neon", // 非法值应被忽略
            playback: PlaybackPatch(autoNext: false, defaultQuality: "1080P", volume: 1.5), // 1.5 越界应被忽略
            downloads: DownloadsPatch(quality: "720p"),
            notifications: NotificationsPatch(enabled: false)
        )
        let next = SettingsRules.applyPatch(current: current, patch: patch)
        XCTAssertEqual(next.locale, "en-US")
        XCTAssertEqual(next.theme, "system")
        XCTAssertEqual(next.playback.autoNext, false)
        XCTAssertEqual(next.playback.defaultQuality, "1080p")
        XCTAssertEqual(next.playback.volume, 1)
        XCTAssertEqual(next.downloads.quality, "720p")
        XCTAssertEqual(next.notifications.enabled, false)
        // 不修改入参
        XCTAssertEqual(current.locale, "zh-CN")
        XCTAssertEqual(current.playback.autoNext, true)
    }

    func testValidateReportsInvalidFields() {
        let patch = SettingsPatch(locale: "", theme: "light", playback: PlaybackPatch(volume: -0.1))
        let errors = SettingsRules.validate(patch)
        XCTAssertEqual(errors.count, 2)
    }

    func testPickSyncableProducesNestedWhitelistShape() throws {
        var settings = SettingsRules.defaultSettings
        settings.theme = "light"
        let syncable = SettingsRules.pickSyncable(settings)
        let data = try JSONEncoder().encode(syncable)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        // 对齐 JS pickSyncableSettings：嵌套结构，仅含白名单字段
        XCTAssertEqual(Set(object.keys), Set(["locale", "theme", "playback", "downloads", "notifications"]))
        XCTAssertEqual(object["theme"] as? String, "light")
        let playback = try XCTUnwrap(object["playback"] as? [String: Any])
        XCTAssertEqual(Set(playback.keys), Set(["autoNext", "defaultQuality", "volume"]))
        XCTAssertEqual(playback["autoNext"] as? Bool, true)
        let downloads = try XCTUnwrap(object["downloads"] as? [String: Any])
        XCTAssertEqual(downloads.keys.sorted(), ["quality"])
        let notifications = try XCTUnwrap(object["notifications"] as? [String: Any])
        XCTAssertEqual(notifications.keys.sorted(), ["enabled"])
    }

    func testFlattenSyncableProducesDottedWhitelistKeys() throws {
        var settings = SettingsRules.defaultSettings
        settings.playback.volume = 0.5
        let flat = SettingsRules.flattenSyncable(settings)
        let data = try JSONEncoder().encode(flat)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(Set(object.keys), Set(SettingsRules.syncableSettingKeys))
        XCTAssertEqual(object["playback.volume"] as? Double, 0.5)
        XCTAssertEqual(object["playback.autoNext"] as? Bool, true)
        XCTAssertEqual(object["notifications.enabled"] as? Bool, true)
    }

    func testNormalizeRepairsInvalidValues() {
        var raw = SettingsRules.defaultSettings
        raw.locale = ""
        raw.theme = "ultra"
        raw.playback.defaultQuality = "4k"
        raw.playback.volume = 9
        raw.downloads.quality = ""
        let normalized = SettingsRules.normalize(raw)
        XCTAssertEqual(normalized.locale, "zh-CN")
        XCTAssertEqual(normalized.theme, "system")
        XCTAssertEqual(normalized.playback.defaultQuality, "auto")
        XCTAssertEqual(normalized.playback.volume, 1)
        XCTAssertEqual(normalized.downloads.quality, "auto")
    }

    // MARK: PlaybackRules

    func testPickNextEpisodeOrdersByVidIndexNotString() {
        let episodes = [
            Episode(seriesId: "s1", vid: "v10", vidIndex: 10),
            Episode(seriesId: "s1", vid: "v2", vidIndex: 2),
            Episode(seriesId: "s1", vid: "v9", vidIndex: 9),
        ]
        XCTAssertEqual(PlaybackRules.pickNextEpisode(episodes, currentVid: "v2")?.vid, "v9")
        XCTAssertEqual(PlaybackRules.pickNextEpisode(episodes, currentVid: "v9")?.vid, "v10")
        XCTAssertNil(PlaybackRules.pickNextEpisode(episodes, currentVid: "v10"))
        XCTAssertNil(PlaybackRules.pickNextEpisode(episodes, currentVid: "missing"))
    }

    func testPickNextEpisodeRespectsAutoNext() {
        let episodes = [
            Episode(seriesId: "s1", vid: "v1", vidIndex: 1),
            Episode(seriesId: "s1", vid: "v2", vidIndex: 2),
        ]
        XCTAssertNil(PlaybackRules.pickNextEpisode(episodes, currentVid: "v1", autoNext: false))
        XCTAssertEqual(PlaybackRules.pickNextEpisode(episodes, currentVid: "v1", autoNext: true)?.vid, "v2")
    }

    func testResumePositionClamping() {
        // 对齐 JS computeResumePosition：四舍五入保留 1 位小数
        let normal = PlaybackProgress(seriesId: "s1", vid: "v1", positionSec: 12.9, durationSec: 100, completed: false)
        XCTAssertEqual(PlaybackRules.resumePosition(progress: normal), 12.9, accuracy: 0.0001)
        XCTAssertEqual(PlaybackRules.resumePosition(progress: normal, durationSec: 200), 12.9, accuracy: 0.0001)

        let precise = PlaybackProgress(seriesId: "s1", vid: "v1", positionSec: 12.34, durationSec: 100, completed: false)
        XCTAssertEqual(PlaybackRules.resumePosition(progress: precise), 12.3, accuracy: 0.0001)

        // 超过 duration - 1 时被裁剪到 duration - 1
        let nearEnd = PlaybackProgress(seriesId: "s1", vid: "v1", positionSec: 500, durationSec: 100, completed: false)
        XCTAssertEqual(PlaybackRules.resumePosition(progress: nearEnd), 99, accuracy: 0.0001)
        XCTAssertEqual(PlaybackRules.resumePosition(progress: nearEnd, durationSec: 30), 29, accuracy: 0.0001)

        // 时长未知（<=0）时只保证非负，不裁剪为 0
        let unknownDuration = PlaybackProgress(seriesId: "s1", vid: "v1", positionSec: 30, durationSec: 0, completed: false)
        XCTAssertEqual(PlaybackRules.resumePosition(progress: unknownDuration), 30, accuracy: 0.0001)

        // 无进度或已完成 → 0
        let noProgress: PlaybackProgress? = nil
        XCTAssertEqual(PlaybackRules.resumePosition(progress: noProgress, durationSec: 100), 0)
        let completed = PlaybackProgress(seriesId: "s1", vid: "v1", positionSec: 40, durationSec: 100, completed: true)
        XCTAssertEqual(PlaybackRules.resumePosition(progress: completed, durationSec: 100), 0)
    }

    func testResetProgressBumpsGeneration() {
        let existing = PlaybackProgress(seriesId: "s1", vid: "v1", vidIndex: 1, positionSec: 80, durationSec: 100, completed: true, intent: .explicit, resetGeneration: 2, updatedAt: 10, updatedBy: "d1")
        let reset = PlaybackRules.resetProgress(existing: existing, seriesId: "s1", vid: "v1", vidIndex: 1, now: 99, updatedBy: "d1")
        XCTAssertEqual(reset.intent, .reset)
        XCTAssertEqual(reset.resetGeneration, 3)
        XCTAssertEqual(reset.positionSec, 0)
        XCTAssertFalse(reset.completed)
        XCTAssertEqual(reset.durationSec, 100)
    }

    // MARK: SyncOrdering

    func testNormalizeUpdatedAt() {
        let now: Double = 1_800_000_000_000
        XCTAssertEqual(SyncOrdering.normalizeUpdatedAt(.nan, now: now), 0)
        XCTAssertEqual(SyncOrdering.normalizeUpdatedAt(-5, now: now), 0)
        XCTAssertEqual(SyncOrdering.normalizeUpdatedAt(0, now: now), 0)
        XCTAssertEqual(SyncOrdering.normalizeUpdatedAt(now - 1000, now: now), now - 1000)
        XCTAssertEqual(SyncOrdering.normalizeUpdatedAt(now + 60_000, now: now), now + 60_000)
        // 超出 now + 5 分钟的时钟偏差 → 记为 now
        XCTAssertEqual(SyncOrdering.normalizeUpdatedAt(now + 10 * 60_000, now: now), now)
    }

    func testCompareOpsTieBreakers() {
        let now: Double = 1_800_000_000_000
        func op(_ opId: String, _ deviceId: String, _ updatedAt: Double) -> SyncChange {
            return SyncChange(opId: opId, entity: .library, entityId: "library:s1", updatedAt: updatedAt, deviceId: deviceId)
        }
        XCTAssertEqual(SyncOrdering.compareOps(op("a", "devA", 100), op("b", "devA", 200), now: now), .orderedAscending)
        XCTAssertEqual(SyncOrdering.compareOps(op("b", "devB", 100), op("a", "devA", 100), now: now), .orderedDescending)
        XCTAssertEqual(SyncOrdering.compareOps(op("a", "devA", 100), op("b", "devA", 100), now: now), .orderedAscending)
        XCTAssertEqual(SyncOrdering.compareOps(op("a", "devA", 100), op("a", "devA", 100), now: now), .orderedSame)
        XCTAssertTrue(SyncOrdering.isWinner(op("b", "devA", 100), over: op("a", "devA", 100), now: now))
    }

    func testSortedAscendingPutsWinnerLast() {
        let now: Double = 1_800_000_000_000
        let ops = [
            SyncChange(opId: "op-2", entity: .library, entityId: "library:s1", updatedAt: 500, deviceId: "devA"),
            SyncChange(opId: "op-1", entity: .library, entityId: "library:s1", updatedAt: 500, deviceId: "devB"),
            SyncChange(opId: "op-3", entity: .library, entityId: "library:s1", updatedAt: 400, deviceId: "devZ"),
        ]
        let sorted = SyncOrdering.sortedAscending(ops, now: now)
        XCTAssertEqual(sorted.map { $0.opId }, ["op-3", "op-2", "op-1"])
    }

    func testSyncChangeRoundTripKeepsUnknownFields() throws {
        let json = #"{"protocolVersion":"1.0","opId":"op-1","entity":"library","entityId":"library:s1","fields":{"favorite":true,"title":"测试","extra":{"nested":1}},"baseVersion":3,"updatedAt":1700000000000,"deviceId":"devA","tombstone":false,"unknownTopLevel":"kept"}"#
        let change = try JSONDecoder().decode(SyncChange.self, from: Data(json.utf8))
        XCTAssertEqual(change.baseVersion, 3)
        XCTAssertNil(change.dataVersion)
        XCTAssertEqual(change.fields["favorite"], .bool(true))
        XCTAssertEqual(change.fields["title"], .string("测试"))
        XCTAssertEqual(change.typedEntity, .library)
    }
}
