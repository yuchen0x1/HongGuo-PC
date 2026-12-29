package com.hongguo.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * core 规则单元测试（JUnit4）。
 *
 * 注意：本机（无 JDK/Gradle/Android SDK 的离线环境）**未运行**这些测试；
 * 联网并在 Android Studio / Gradle 环境执行 `:core:test` 后方可视为通过。
 * 期望值已按当前 JS 实现（src/core/models.mjs、settings.mjs、playback.mjs、sync/protocol.mjs）核对；
 * 后续应以跨语言 conformance 夹具替代手写期望。
 */
class CoreRulesTest {

    // ---------- EntityIds ----------

    @Test
    fun entityIdsMatchJsFormat() {
        assertEquals("series:1001:episode:abc", EntityIds.episodeKey("1001", "abc"))
        assertEquals("series:1001:episode:abc", EntityIds.progressEntityId("1001", "abc"))
        assertEquals("series:1001:resume", EntityIds.resumePointerEntityId("1001"))
        assertEquals("library:1001", EntityIds.libraryEntityId("1001"))
        assertEquals("watch:1001:abc", EntityIds.watchEntityId("1001", "abc"))
        assertEquals("settings:user", EntityIds.settingsEntityId())
        assertEquals("device:dev-1", EntityIds.deviceEntityId("dev-1"))
        assertEquals("download:dev-1:task-9", EntityIds.downloadEntityId("dev-1", "task-9"))
    }

    // ---------- SettingsRules ----------

    @Test
    fun defaultSettingsMatchContract() {
        val defaults = SettingsRules.DEFAULT_SETTINGS
        assertEquals(1, defaults.schemaVersion)
        assertEquals("zh-CN", defaults.locale)
        assertEquals("system", defaults.theme)
        assertTrue(defaults.playback.autoNext)
        assertEquals("auto", defaults.playback.defaultQuality)
        assertEquals(1.0, defaults.playback.volume.toDouble(), 0.0001)
        assertEquals("auto", defaults.downloads.quality)
        assertTrue(defaults.notifications.enabled)
        assertTrue(defaults.deviceLocal.isEmpty())
    }

    @Test
    fun whitelistsSeparateSyncableAndDeviceLocalKeys() {
        assertEquals(
            listOf(
                "locale",
                "theme",
                "playback.autoNext",
                "playback.defaultQuality",
                "playback.volume",
                "downloads.quality",
                "notifications.enabled",
            ),
            SettingsRules.SYNCABLE_KEYS,
        )
        for (key in listOf("proxy", "downloadDirectory", "windowBounds", "closeToTray", "gpuSafeMode", "zoomFactor", "trayEnabled", "deviceLocal")) {
            assertTrue("设备本地键缺失: $key", key in SettingsRules.DEVICE_LOCAL_KEYS)
            assertFalse("设备本地键不应可同步: $key", key in SettingsRules.SYNCABLE_KEYS)
        }
    }

    @Test
    fun applyPatchOnlyAppliesWhitelistedValidFields() {
        val current = SettingsRules.DEFAULT_SETTINGS
        val updated = SettingsRules.applyPatch(
            current,
            mapOf(
                "theme" to "dark",
                "playback" to mapOf("autoNext" to false, "defaultQuality" to "720p", "volume" to 0.5),
                "downloads.quality" to "1080p",
                "notifications.enabled" to false,
                "proxy" to "http://127.0.0.1:7890", // 设备本地/未知键：忽略
                "unknownField" to "x", // 未知键：忽略
                "locale" to 123, // 类型非法：忽略
            ),
        )
        assertEquals("dark", updated.theme)
        assertFalse(updated.playback.autoNext)
        assertEquals("720p", updated.playback.defaultQuality)
        assertEquals(0.5, updated.playback.volume.toDouble(), 0.0001)
        assertEquals("1080p", updated.downloads.quality)
        assertFalse(updated.notifications.enabled)
        assertEquals("zh-CN", updated.locale)
        assertTrue("deviceLocal 不应被补丁写入", updated.deviceLocal.isEmpty())
        // 不修改入参
        assertEquals("system", current.theme)
        assertTrue(current.playback.autoNext)
    }

    @Test
    fun applyPatchIgnoresOutOfRangeAndFlatDottedKeysWork() {
        val updated = SettingsRules.applyPatch(
            SettingsRules.DEFAULT_SETTINGS,
            mapOf(
                "playback.volume" to 2.0, // 越界：忽略
                "playback.autoNext" to true, // 与默认一致，但仍为白名单字段
                "downloads.quality" to "4k", // 不在允许列表：忽略
                "theme" to "neon", // 非法主题：忽略
            ),
        )
        assertEquals(1.0, updated.playback.volume.toDouble(), 0.0001)
        assertEquals("auto", updated.downloads.quality)
        assertEquals("system", updated.theme)
        assertTrue(updated.playback.autoNext)
    }

    @Test
    fun applyPatchNormalizesValuesLikeJsSettings() {
        val updated = SettingsRules.applyPatch(
            SettingsRules.DEFAULT_SETTINGS,
            mapOf(
                "theme" to " Dark ",
                "downloads.quality" to "720P",
                "locale" to "zh_cn",
                "playback.volume" to 0.12345,
            ),
        )
        assertEquals("dark", updated.theme)
        assertEquals("720p", updated.downloads.quality)
        assertEquals("zh-CN", updated.locale)
        // Math.round(0.12345 * 1000) / 1000 = 0.123
        assertEquals(0.123, updated.playback.volume.toDouble(), 0.0001)
        assertEquals("zh-CN", SettingsRules.normalizeLocale("ZH-cn"))
        assertNull(SettingsRules.normalizeLocale("not a locale"))
        assertNull(SettingsRules.normalizeQuality("4k"))
        assertNull(SettingsRules.normalizeVolume(1.5))
        assertNull(SettingsRules.normalizeVolume(Double.NaN))
    }

    @Test
    fun nestedPatchWinsOverFlatDottedKey() {
        val updated = SettingsRules.applyPatch(
            SettingsRules.DEFAULT_SETTINGS,
            mapOf(
                "playback.autoNext" to true,
                "playback" to mapOf("autoNext" to false),
            ),
        )
        // 与 JS readField 一致：嵌套字段优先于扁平点分键
        assertFalse(updated.playback.autoNext)
    }

    @Test
    fun pickSyncableExcludesDeviceLocalAndMetadata() {
        val settings = SettingsRules.DEFAULT_SETTINGS.copy(
            deviceLocal = mapOf("proxy" to "http://127.0.0.1:7890", "downloadDirectory" to "content://downloads/tree"),
            metadata = mapOf("origin" to "android"),
        )
        val syncable = SettingsRules.pickSyncable(settings)
        assertEquals(setOf("locale", "theme", "playback", "downloads", "notifications"), syncable.keys)
        assertFalse(syncable.containsKey("deviceLocal"))
        assertFalse(syncable.containsKey("metadata"))
        @Suppress("UNCHECKED_CAST")
        val playback = syncable["playback"] as Map<String, Any?>
        assertEquals(setOf("autoNext", "defaultQuality", "volume"), playback.keys)
    }

    @Test
    fun validatePatchReportsTypeErrorsForWhitelistedKeysOnly() {
        val bad = SettingsRules.validatePatch(mapOf("theme" to "neon", "playback.autoNext" to "yes", "proxy" to 42))
        assertFalse(bad.valid)
        assertEquals(2, bad.errors.size)
        val good = SettingsRules.validatePatch(mapOf("theme" to "light", "proxy" to "anything"))
        assertTrue(good.valid)
        assertTrue(good.errors.isEmpty())
    }

    // ---------- PlaybackRules ----------

    private fun episode(vid: String, vidIndex: Int, seriesId: String = "1001") =
        Episode(seriesId = seriesId, vid = vid, vidIndex = vidIndex, title = "第${vidIndex}集")

    @Test
    fun pickNextEpisodeSortsByVidIndexNotByString() {
        val episodes = listOf(
            episode("ep10", 10),
            episode("ep2", 2),
            episode("ep1", 1),
            episode("ep9", 9),
        )
        assertEquals("ep2", PlaybackRules.pickNextEpisode(episodes, "ep1")?.vid)
        assertEquals("ep9", PlaybackRules.pickNextEpisode(episodes, "ep2")?.vid)
        assertEquals("ep10", PlaybackRules.pickNextEpisode(episodes, "ep9")?.vid)
        assertNull("最后一集没有下一集", PlaybackRules.pickNextEpisode(episodes, "ep10"))
    }

    @Test
    fun pickNextEpisodeRespectsAutoNextAndUnknownCurrent() {
        val episodes = listOf(episode("a", 1), episode("b", 2))
        assertNull(PlaybackRules.pickNextEpisode(episodes, "a", autoNext = false))
        assertNull(PlaybackRules.pickNextEpisode(episodes, "missing"))
        assertNull(PlaybackRules.pickNextEpisode(emptyList(), "a"))
        assertEquals("b", PlaybackRules.pickNextEpisode(episodes, "a", autoNext = true)?.vid)
        assertEquals("a", PlaybackRules.pickPreviousEpisode(episodes, "b")?.vid)
        assertNull(PlaybackRules.pickPreviousEpisode(episodes, "a"))
    }

    @Test
    fun pickNextEpisodeHandlesDuplicateVidIndexDeterministically() {
        val episodes = listOf(episode("z", 1), episode("a", 1), episode("c", 2))
        // 排序并列时按 vid 字符串：a(1), z(1), c(2)
        assertEquals("z", PlaybackRules.pickNextEpisode(episodes, "a")?.vid)
        assertEquals("c", PlaybackRules.pickNextEpisode(episodes, "z")?.vid)
    }

    @Test
    fun resumePositionMatchesComputeResumePositionRules() {
        assertEquals(0.0, PlaybackRules.resumePosition(null), 0.0)
        assertEquals(0.0, PlaybackRules.computeResumePosition(null, 100.0), 0.0)

        val progress = PlaybackProgress(seriesId = "1001", vid = "ep1", vidIndex = 1, positionSec = 30.0, durationSec = 100.0)
        assertEquals(30.0, PlaybackRules.resumePosition(progress), 0.0001)
        assertEquals(30.0, PlaybackRules.computeResumePosition(progress), 0.0001)
        // 显式 duration 优先且会重新裁剪：position < duration-1 时保持原位置，
        // position > explicitDuration-1 时裁剪到 explicitDuration-1（与 JS computeResumePosition 一致）
        assertEquals(30.0, PlaybackRules.resumePosition(progress, 50.0), 0.0001)
        assertEquals(24.0, PlaybackRules.resumePosition(progress, 25.0), 0.0001)
        // completed -> 0
        assertEquals(0.0, PlaybackRules.resumePosition(progress.copy(completed = true)), 0.0)
        // 负数位置按 0 处理
        assertEquals(0.0, PlaybackRules.resumePosition(progress.copy(positionSec = -5.0)), 0.0)
        // 超过 duration-1 裁剪到 duration-1
        assertEquals(99.0, PlaybackRules.resumePosition(progress.copy(positionSec = 250.0)), 0.0001)
        // 时长未知（durationSec <= 0 且无显式 duration）：仅保留非负位置，不强制归零（与 JS 一致）
        assertEquals(30.0, PlaybackRules.resumePosition(progress.copy(durationSec = 0.0)), 0.0001)
        // 非有限值回退 0
        assertEquals(0.0, PlaybackRules.resumePosition(progress.copy(positionSec = Double.NaN)), 0.0)
        // 四舍五入到 0.1 秒
        assertEquals(30.5, PlaybackRules.resumePosition(progress.copy(positionSec = 30.46)), 0.0001)
        assertEquals(30.5, PlaybackRules.resumePosition(progress.copy(positionSec = 30.54)), 0.0001)
    }

    @Test
    fun playbackIntentWireValuesMatchJs() {
        assertEquals("sample", PlaybackIntent.SAMPLE.wire)
        assertEquals("seek", PlaybackIntent.SEEK.wire)
        assertEquals("reset", PlaybackIntent.RESET.wire)
        assertEquals("explicit", PlaybackIntent.EXPLICIT.wire)
        assertEquals(PlaybackIntent.SAMPLE, PlaybackIntent.fromWire("unknown"))
        assertEquals(PlaybackIntent.SEEK, PlaybackIntent.fromWire("seek"))
        assertEquals("queued", DownloadStatus.QUEUED.wire)
        assertEquals(DownloadStatus.CANCELLED, DownloadStatus.fromWire("cancelled"))
    }

    // ---------- SyncEnvelope ----------

    private fun change(
        opId: String,
        updatedAt: Long,
        deviceId: String = "device-a",
        entity: String = "playbackProgress",
        entityId: String = "series:1001:episode:ep1",
        baseVersion: Int = 0,
        protocolVersion: String = "1.0",
    ) = SyncChange(
        protocolVersion = protocolVersion,
        opId = opId,
        entity = entity,
        entityId = entityId,
        fields = mapOf("positionSec" to 12.5),
        baseVersion = baseVersion,
        updatedAt = updatedAt,
        deviceId = deviceId,
    )

    @Test
    fun validateChangeAcceptsWellFormedEnvelope() {
        assertTrue(SyncEnvelope.validateChange(change("op-1", 1000L)).valid)
        assertTrue(SyncEnvelope.validateChange(change("op-2", 1000L, entity = "library", entityId = "library:1001")).valid)
        assertTrue(SyncEnvelope.validateChange(change("op-3", 1000L, entity = "settings", entityId = "settings:user")).valid)
        assertTrue(SyncEnvelope.validateChange(change("op-4", 1000L, entity = "resumePointer", entityId = "series:1001:resume")).valid)
        assertTrue(SyncEnvelope.validateChange(change("op-5", 1000L, entity = "watch", entityId = "watch:1001:ep1")).valid)
        assertTrue(SyncEnvelope.validateChange(change("op-6", 1000L, entity = "device", entityId = "device:dev-1")).valid)
        assertTrue(SyncEnvelope.validateChange(change("op-7", 1000L, entity = "download", entityId = "download:dev-1:task-9")).valid)
    }

    @Test
    fun validateChangeRejectsMalformedEnvelope() {
        assertFalse(SyncEnvelope.validateChange(change("", 1000L)).valid)
        assertFalse(SyncEnvelope.validateChange(change("x".repeat(201), 1000L)).valid)
        assertFalse(SyncEnvelope.validateChange(change("op-1", 1000L, protocolVersion = "")).valid)
        assertFalse(SyncEnvelope.validateChange(change("op-1", 1000L, protocolVersion = "1.0-beta")).valid)
        assertFalse(SyncEnvelope.validateChange(change("op-1", 1000L, entity = "unknown", entityId = "library:1001")).valid)
        assertFalse(SyncEnvelope.validateChange(change("op-1", 1000L, entity = "library", entityId = "series:1001")).valid)
        assertFalse(SyncEnvelope.validateChange(change("op-1", 1000L, baseVersion = -1)).valid)
        assertFalse(SyncEnvelope.validateChange(change("op-1", 1000L, deviceId = "")).valid)
        assertFalse(SyncEnvelope.validateChange(change("op-1", 1000L, entity = "settings", entityId = "settings:other")).valid)
        // entityId 片段不能含空白/冒号（冒号只会导致分段数不符）
        assertFalse(SyncEnvelope.validateChange(change("op-1", 1000L, entity = "library", entityId = "library:bad id")).valid)
    }

    @Test
    fun protocolVersionFormatAndSupportAreSeparateChecks() {
        val newer = change("op-1", 1000L, protocolVersion = "2.0")
        // 与 JS validateChange 一致：格式合法即通过基本校验，不受支持的主版本由协议协商/显式开关拒绝
        assertTrue(SyncEnvelope.validateChange(newer).valid)
        assertFalse(SyncEnvelope.validateChange(newer, requireSupportedProtocol = true).valid)
        assertTrue(SyncEnvelope.validateChange(change("op-1", 1000L, protocolVersion = "1.9"), requireSupportedProtocol = true).valid)
        assertFalse(SyncEnvelope.isSupportedProtocolVersion("2.0"))
        assertFalse(SyncEnvelope.isSupportedProtocolVersion("v1.0"))
        assertTrue(SyncEnvelope.isSupportedProtocolVersion("1.0"))
        // 与 JS 一致：updatedAt 仅要求有限数，负数由 normalizeUpdatedAt 归零
        assertTrue(SyncEnvelope.validateChange(change("op-1", -5L)).valid)
    }

    @Test
    fun parseEntityIdMatchesProtocolShapes() {
        assertEquals("library", SyncEnvelope.parseEntityId("library:1001"))
        assertEquals("playbackProgress", SyncEnvelope.parseEntityId("series:1001:episode:ep1"))
        assertEquals("resumePointer", SyncEnvelope.parseEntityId("series:1001:resume"))
        assertEquals("watch", SyncEnvelope.parseEntityId("watch:1001:ep1"))
        assertEquals("settings", SyncEnvelope.parseEntityId("settings:user"))
        assertEquals("device", SyncEnvelope.parseEntityId("device:dev-1"))
        assertEquals("download", SyncEnvelope.parseEntityId("download:dev-1:task-9"))
        assertNull(SyncEnvelope.parseEntityId("series:1001"))
        assertNull(SyncEnvelope.parseEntityId("settings:other"))
        assertNull(SyncEnvelope.parseEntityId("library:"))
        assertNull(SyncEnvelope.parseEntityId("library:a:b"))
        assertNull(SyncEnvelope.parseEntityId("library:bad token"))
        assertNull(SyncEnvelope.parseEntityId(""))
        assertTrue(SyncEnvelope.entityIdMatchesEntity("library", "library:1001"))
        assertFalse(SyncEnvelope.entityIdMatchesEntity("library", "series:1001:episode:ep1"))
    }

    @Test
    fun compareOpsUsesUpdatedAtThenDeviceIdThenOpIdAscending() {
        val a = change("op-1", 1000L)
        val b = change("op-2", 1000L)
        val c = change("op-1", 1000L, deviceId = "device-b")
        val d = change("op-0", 2000L, deviceId = "device-0")
        assertTrue(SyncEnvelope.compareOps(a, b) < 0)
        assertTrue(SyncEnvelope.compareOps(b, a) > 0)
        assertEquals(0, SyncEnvelope.compareOps(a, a))
        // 同一时间戳：deviceId 升序在 opId 之前
        assertTrue(SyncEnvelope.compareOps(a, c) < 0)
        // 时间戳优先于 deviceId
        assertTrue(SyncEnvelope.compareOps(d, c) > 0)
        val sorted = SyncEnvelope.sortOps(listOf(d, c, b, a))
        assertEquals(listOf("op-1", "op-2", "op-1", "op-0"), sorted.map { it.opId })
        assertEquals(listOf("device-a", "device-a", "device-b", "device-0"), sorted.map { it.deviceId })
        assertEquals(d, SyncEnvelope.pickWinner(c, d))
        assertEquals(b, SyncEnvelope.pickWinner(a, b))
    }

    @Test
    fun normalizeUpdatedAtClampsInvalidAndFutureValues() {
        val now = 1_000_000L
        assertEquals(0L, SyncEnvelope.normalizeUpdatedAt(-1L, now))
        assertEquals(0L, SyncEnvelope.normalizeUpdatedAt(0L, now))
        assertEquals(now, SyncEnvelope.normalizeUpdatedAt(now + 10 * 60_000L, now))
        assertEquals(now + 5 * 60_000L, SyncEnvelope.normalizeUpdatedAt(now + 5 * 60_000L, now))
        assertEquals(now - 10_000L, SyncEnvelope.normalizeUpdatedAt(now - 10_000L, now))
        // 与 JS 一致：now 无效（<=0）时，正时间被视为超过 now + skew 而被钳制到 now
        assertEquals(0L, SyncEnvelope.normalizeUpdatedAt(1_000_000L, 0L))
        assertEquals(100L, SyncEnvelope.normalizeUpdatedAt(100L, 0L, maxFutureSkewMs = 500L))
    }

    @Test
    fun syncChangeCopyKeepsFieldsAndTogglesTombstone() {
        val original = change("op-9", 1234L)
        val copy = original.copy(tombstone = true)
        assertNotNull(copy)
        assertEquals("1.0", copy.protocolVersion)
        assertEquals(12.5, copy.fields["positionSec"])
        assertTrue(copy.tombstone)
        assertFalse(original.tombstone)
    }
}
