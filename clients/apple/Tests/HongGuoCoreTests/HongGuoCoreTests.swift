// HongGuoCoreTests — XCTest 用例（Swift Package 测试目标）
// 状态：未运行。当前 Windows 环境没有 Swift 工具链；需在 macOS 上执行 `swift test`（或在 Xcode 中运行）。
// 这些用例对齐 conformance/sync/*.json 的关键不变量（排序、reset 代际、墓碑条件、快照防复活、
// 下载敏感字段剥离），是“规则镜像自检”，不替代跨语言夹具执行。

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

    // MARK: 契约对齐回归用例（conformance/sync）

    /// 回归：Swift 正则默认大小写敏感，曾导致 "zh-CN"/"en-US" 被误判为 nil。
    func testNormalizeLocaleAcceptsUppercaseBCP47Region() {
        XCTAssertEqual(SettingsRules.normalizeLocale("zh-CN"), "zh-CN")
        XCTAssertEqual(SettingsRules.normalizeLocale("en-us"), "en-US")
        XCTAssertEqual(SettingsRules.normalizeLocale("zh_Hans_CN"), "zh-Hans-CN")
        XCTAssertNil(SettingsRules.normalizeLocale("123"))
        XCTAssertNil(SettingsRules.normalizeLocale(""))
    }

    /// JS 字符串比较按 UTF-16 码元；Swift String `<` 使用规范等价，二者不等价。
    func testUTF16CodeUnitOrderingMatchesJS() {
        let composed = "é"          // U+00E9
        let decomposed = "e\u{0301}" // U+0065 U+0301
        XCTAssertEqual(SyncOrdering.compareUTF16(composed, decomposed), .orderedDescending)
        XCTAssertEqual(SyncOrdering.compareUTF16("dev-a", "dev-b"), .orderedAscending)
        XCTAssertEqual(SyncOrdering.compareUTF16("op-1", "op-2"), .orderedAscending)
    }

    func testEntityIdParsingMatchesConformance() {
        XCTAssertEqual(EntityIds.parse("library:s1")?.entity, .library)
        XCTAssertEqual(EntityIds.parse("series:s1:episode:v3")?.vid, "v3")
        XCTAssertEqual(EntityIds.parse("series:s1:resume")?.entity, .resumePointer)
        XCTAssertEqual(EntityIds.parse("watch:s1:resume")?.entity, .watch)
        XCTAssertEqual(EntityIds.parse("settings:user")?.entity, .settings)
        XCTAssertEqual(EntityIds.parse("download:dev-a:task-1")?.taskId, "task-1")
        for invalid in ["", "library:", "series:s1:episodes:v1", "series:s1:resume:extra",
                        "watch:s1:v1:extra", "settings:other", "download:dev-a", "bookmark:s1"] {
            XCTAssertNil(EntityIds.parse(invalid), "非法 entityId 应返回 nil: \(invalid)")
        }
        XCTAssertFalse(EntityIds.isValidIdToken(""))
        XCTAssertFalse(EntityIds.isValidIdToken("s:1"))
        XCTAssertFalse(EntityIds.isValidIdToken("v 1"))
    }

    func testValidateClientPayloadRejectsDataVersionAndMismatches() {
        let valid = SyncChange(opId: "op-valid", entity: .library, entityId: "library:s1",
                               fields: [.string("favorite"): .bool(true)], updatedAt: 1790000000000, deviceId: "dev-a")
        XCTAssertEqual(SyncOrdering.validateClientPayload(valid), [])

        var withDataVersion = valid
        withDataVersion.dataVersion = 7
        XCTAssertTrue(SyncOrdering.validateClientPayload(withDataVersion).contains("DATA_VERSION_NOT_ALLOWED"))

        let mismatch = SyncChange(opId: "op-mm", entity: .library, entityId: "watch:s1:v1",
                                  updatedAt: 1790000000000, deviceId: "dev-a")
        XCTAssertTrue(SyncOrdering.validateClientPayload(mismatch).contains("ENTITY_ID_MISMATCH"))

        let negativeBase = SyncChange(opId: "op-bv", entity: .library, entityId: "library:s1",
                                      baseVersion: -1, updatedAt: 1790000000000, deviceId: "dev-a")
        XCTAssertTrue(SyncOrdering.validateClientPayload(negativeBase).contains("BASE_VERSION_INVALID"))

        let emptyOp = SyncChange(opId: "   ", entity: .library, entityId: "library:s1",
                                 updatedAt: 1790000000000, deviceId: "dev-a")
        XCTAssertTrue(SyncOrdering.validateClientPayload(emptyOp).contains("OP_ID_INVALID"))

        let unknownEntity = SyncChange(opId: "op-ue", entity: "bookmark", entityId: "library:s1",
                                       updatedAt: 1790000000000, deviceId: "dev-a")
        XCTAssertTrue(SyncOrdering.validateClientPayload(unknownEntity).contains("ENTITY_INVALID"))
    }

    /// conformance/sync/playback-progress.json: progress-new-generation-reset-overrides-completed
    func testNewGenerationResetOverridesCompleted() {
        let current = SyncRules.ProgressRecord(
            fields: PlaybackProgress(seriesId: "s1", vid: "v3", vidIndex: 3, positionSec: 299,
                                     durationSec: 300, completed: true, intent: .sample, resetGeneration: 0),
            dataVersion: 5, updatedAt: 1790000003000, deviceId: "dev-a", lastOpId: "op-a3")
        let incoming = SyncChange(
            opId: "op-b2", entity: .playbackProgress, entityId: "series:s1:episode:v3",
            fields: [
                "vid": .string("v3"), "vidIndex": .number(3), "positionSec": .number(50),
                "durationSec": .number(300), "completed": .bool(true),
                "intent": .string("reset"), "resetGeneration": .number(1),
            ],
            baseVersion: 0, updatedAt: 1790000000000, deviceId: "dev-b")
        let decision = SyncRules.resolveProgress(current: current, incoming: incoming, baseVersion: 0, now: 1790000000000)
        XCTAssertEqual(decision.status, "applied")
        XCTAssertEqual(decision.reason, "NEW_GENERATION")
        XCTAssertEqual(decision.record?.positionSec, 0)
        XCTAssertEqual(decision.record?.completed, false)
        XCTAssertEqual(decision.record?.intent, .reset)
        XCTAssertEqual(decision.record?.resetGeneration, 1)
    }

    func testOldGenerationSampleCannotOverrideReset() {
        let current = SyncRules.ProgressRecord(
            fields: PlaybackProgress(seriesId: "s1", vid: "v3", vidIndex: 3, positionSec: 0,
                                     durationSec: 300, completed: false, intent: .reset, resetGeneration: 1),
            dataVersion: 9, updatedAt: 1790000001000, deviceId: "dev-a", lastOpId: "op-reset")
        let incoming = SyncChange(
            opId: "op-b3", entity: .playbackProgress, entityId: "series:s1:episode:v3",
            fields: [
                "vid": .string("v3"), "positionSec": .number(299), "completed": .bool(true),
                "intent": .string("sample"), "resetGeneration": .number(0),
            ],
            baseVersion: 5, updatedAt: 1790000003000, deviceId: "dev-b")
        let decision = SyncRules.resolveProgress(current: current, incoming: incoming, baseVersion: 5, now: 1790000000000)
        XCTAssertEqual(decision.status, "ignored")
        XCTAssertEqual(decision.reason, "STALE_GENERATION")
        XCTAssertNil(decision.record)
    }

    func testSampleCannotRaiseGeneration() {
        let current = SyncRules.ProgressRecord(
            fields: PlaybackProgress(seriesId: "s1", vid: "v3", vidIndex: 3, positionSec: 30,
                                     durationSec: 300, intent: .sample, resetGeneration: 0),
            dataVersion: 5, updatedAt: 1790000001000, deviceId: "dev-a", lastOpId: "op-a1")
        let incoming = SyncChange(
            opId: "op-b5", entity: .playbackProgress, entityId: "series:s1:episode:v3",
            fields: ["intent": .string("sample"), "resetGeneration": .number(1), "positionSec": .number(60)],
            baseVersion: 4, updatedAt: 1790000003000, deviceId: "dev-b")
        let decision = SyncRules.resolveProgress(current: current, incoming: incoming, baseVersion: 4, now: 1790000000000)
        XCTAssertEqual(decision.reason, "GENERATION_NOT_ALLOWED")
    }

    func testIntentPriorityAndCompletedPriority() {
        let now: Double = 1790000000000
        let seekCurrent = SyncRules.ProgressRecord(
            fields: PlaybackProgress(seriesId: "s1", vid: "v3", vidIndex: 3, positionSec: 75,
                                     durationSec: 300, intent: .sample, resetGeneration: 0),
            dataVersion: 5, updatedAt: 1790000003000, deviceId: "dev-a", lastOpId: "op-a3")
        let seek = SyncChange(
            opId: "op-b6", entity: .playbackProgress, entityId: "series:s1:episode:v3",
            fields: ["intent": .string("seek"), "positionSec": .number(80), "resetGeneration": .number(0)],
            baseVersion: 4, updatedAt: 1790000000000, deviceId: "dev-b")
        XCTAssertEqual(SyncRules.resolveProgress(current: seekCurrent, incoming: seek, baseVersion: 4, now: now).reason, "WON_INTENT")

        var completedCurrent = seekCurrent
        completedCurrent.fields.intent = .seek
        let completedSample = SyncChange(
            opId: "op-b8", entity: .playbackProgress, entityId: "series:s1:episode:v3",
            fields: ["intent": .string("sample"), "completed": .bool(true), "positionSec": .number(300), "resetGeneration": .number(0)],
            baseVersion: 4, updatedAt: 1790000000000, deviceId: "dev-b")
        XCTAssertEqual(SyncRules.resolveProgress(current: completedCurrent, incoming: completedSample, baseVersion: 4, now: now).reason, "INTENT_PRIORITY")

        let sampleCurrent = SyncRules.ProgressRecord(
            fields: PlaybackProgress(seriesId: "s1", vid: "v3", vidIndex: 3, positionSec: 50,
                                     durationSec: 300, intent: .sample, resetGeneration: 0),
            dataVersion: 5, updatedAt: 1790000003000, deviceId: "dev-a", lastOpId: "op-a3")
        XCTAssertEqual(SyncRules.resolveProgress(current: sampleCurrent, incoming: completedSample, baseVersion: 4, now: now).reason, "WON_COMPLETED")
    }

    func testCausalSuccessorAndTotalOrderForProgress() {
        let now: Double = 1790000000000
        let current = SyncRules.ProgressRecord(
            fields: PlaybackProgress(seriesId: "s1", vid: "v3", vidIndex: 3, positionSec: 120,
                                     durationSec: 300, intent: .seek, resetGeneration: 0),
            dataVersion: 5, updatedAt: 1790000002000, deviceId: "dev-a", lastOpId: "op-a2")
        let causal = SyncChange(
            opId: "op-b1", entity: .playbackProgress, entityId: "series:s1:episode:v3",
            fields: ["intent": .string("sample"), "positionSec": .number(130), "resetGeneration": .number(0)],
            baseVersion: 5, updatedAt: 1790000000000, deviceId: "dev-b")
        XCTAssertEqual(SyncRules.resolveProgress(current: current, incoming: causal, baseVersion: 5, now: now).reason, "CAUSAL")

        let later = SyncChange(
            opId: "op-b10", entity: .playbackProgress, entityId: "series:s1:episode:v3",
            fields: ["intent": .string("seek"), "positionSec": .number(60), "resetGeneration": .number(0)],
            baseVersion: 4, updatedAt: 1790000002000, deviceId: "dev-b")
        let sampleCurrent = SyncRules.ProgressRecord(
            fields: PlaybackProgress(seriesId: "s1", vid: "v3", vidIndex: 3, positionSec: 50,
                                     durationSec: 300, intent: .sample, resetGeneration: 0),
            dataVersion: 5, updatedAt: 1790000001000, deviceId: "dev-a", lastOpId: "op-a1")
        XCTAssertEqual(SyncRules.resolveProgress(current: sampleCurrent, incoming: later, baseVersion: 4, now: now).reason, "WON_ORDER")
    }

    func testProgressTombstoneNotSupported() {
        let incoming = SyncChange(opId: "op-b15", entity: .playbackProgress,
                                  entityId: "series:s1:episode:v3", baseVersion: 5,
                                  updatedAt: 1790000003000, deviceId: "dev-b", tombstone: true)
        XCTAssertEqual(SyncRules.resolveProgress(current: nil, incoming: incoming, baseVersion: 5, now: 1790000000000).reason,
                       "TOMBSTONE_NOT_SUPPORTED")
    }

    func testTombstoneGcRequires180DaysAndAllUnrevokedAcks() {
        let version = 42
        let deletedAt: Double = 1_790_000_000_000
        let day: Double = 24 * 3600 * 1000
        let devices = [
            SyncRules.DeviceAckStatus(deviceId: "dev-a", revoked: false, ackCursor: 42),
            SyncRules.DeviceAckStatus(deviceId: "dev-b", revoked: false, ackCursor: 41),
        ]
        // 未满 180 天：不回收
        XCTAssertFalse(SyncRules.canReclaimTombstone(deletedAt: deletedAt, now: deletedAt + 179 * day,
                                                     tombstoneDataVersion: version, devices: devices))
        // 满 180 天但有未撤销设备 ack 落后：不回收
        XCTAssertFalse(SyncRules.canReclaimTombstone(deletedAt: deletedAt, now: deletedAt + 180 * day,
                                                     tombstoneDataVersion: version, devices: devices))
        // 落后设备已撤销、其余未撤销设备全部确认：可回收（不因 activeWindow 提前回收）
        let revokedDevices = [
            SyncRules.DeviceAckStatus(deviceId: "dev-a", revoked: false, ackCursor: 42),
            SyncRules.DeviceAckStatus(deviceId: "dev-b", revoked: true, ackCursor: 41),
        ]
        XCTAssertTrue(SyncRules.canReclaimTombstone(deletedAt: deletedAt, now: deletedAt + 180 * day,
                                                    tombstoneDataVersion: version, devices: revokedDevices))
        XCTAssertTrue(SyncRules.canReclaimTombstone(deletedAt: deletedAt, now: deletedAt + 180 * day,
                                                    tombstoneDataVersion: version, devices: [devices[0]]))
    }

    /// baseVersion > 0 且快照缺实体 → 丢弃（STALE_BASE），防删除前离线修改复活。
    func testSnapshotMissingWithPositiveBaseVersionDiscarded() {
        XCTAssertTrue(SyncRules.shouldDiscardOnSnapshotMissing(baseVersion: 1))
        XCTAssertTrue(SyncRules.shouldDiscardOnSnapshotMissing(baseVersion: 9))
        XCTAssertFalse(SyncRules.shouldDiscardOnSnapshotMissing(baseVersion: 0))
        XCTAssertFalse(SyncRules.canRestoreAfterTombstone(baseVersion: 4, tombstoneDataVersion: 5))
        XCTAssertTrue(SyncRules.canRestoreAfterTombstone(baseVersion: 5, tombstoneDataVersion: 5))
    }

    func testStripDownloadFieldsRemovesSensitiveFields() {
        let fields: [String: JSONValue] = [
            "seriesId": .string("s1"),
            "episodeVid": .string("v3"),
            "title": .string("第 3 集"),
            "status": .string("completed"),
            "destination": .string("/private/var/mobile/Documents/a.mp4"),
            "url": .string("https://cdn.example.com/signed?token=abc"),
            "headers": .object(["Authorization": .string("Bearer xyz")]),
            "bytesLocal": .number(1024),
            "token": .string("secret-token"),
            "cookie": .string("sid=abc"),
        ]
        let result = SyncRules.stripDownloadFields(fields)
        XCTAssertEqual(Set(result.fields.keys), Set(["seriesId", "episodeVid", "title", "status"]))
        for forbidden in SyncRules.downloadForbiddenFields {
            XCTAssertEqual(result.fields[forbidden], nil, "禁止字段必须剥离: \(forbidden)")
        }
        XCTAssertTrue(result.stripped.contains("destination"))
        XCTAssertTrue(result.stripped.contains("url"))
    }

    func testDownloadStatusAndBytesNormalization() throws {
        let json = #"{"id":"t1","status":"queued","progress":12.345,"bytes":{"received":30,"total":100},"destination":"/tmp/a.mp4"}"#
        let task = try JSONDecoder().decode(DownloadTask.self, from: Data(json.utf8))
        XCTAssertEqual(task.status, "pending")
        XCTAssertEqual(task.progress, 12.35, accuracy: 0.0001)
        XCTAssertEqual(task.bytes.received, 30)
        XCTAssertEqual(task.bytes.total, 100)
        XCTAssertEqual(DownloadStatus.normalize("done"), "completed")
        XCTAssertEqual(DownloadStatus.normalize("unknown"), "pending")
        XCTAssertEqual(DownloadTask(id: "t2").status, "pending")
    }

    func testWatchHistoryEntryProgressIsObject() throws {
        let json = #"{"seriesId":"s1","lastVid":"v3","lastVidIndex":3,"progress":{"seriesId":"s1","vid":"v3","positionSec":42.5,"intent":"seek"},"source":"LOCAL"}"#
        let entry = try JSONDecoder().decode(WatchHistoryEntry.self, from: Data(json.utf8))
        XCTAssertEqual(entry.progress.positionSec, 42.5)
        XCTAssertEqual(entry.progress.intent, .seek)
        XCTAssertEqual(entry.source, "local")
        let empty = try JSONDecoder().decode(WatchHistoryEntry.self, from: Data(#"{"seriesId":"s1"}"#.utf8))
        XCTAssertEqual(empty.progress.positionSec, 0)
        XCTAssertEqual(empty.source, "local")
    }
}
