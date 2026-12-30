package com.hongguo.android.data

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import com.hongguo.core.DownloadStatus
import com.hongguo.core.EntityIds
import com.hongguo.core.LibraryItem
import com.hongguo.core.PlaybackIntent
import com.hongguo.core.PlaybackProgress
import com.hongguo.core.SettingsRules
import com.hongguo.core.UserSettings
import com.hongguo.core.WatchHistoryEntry
import org.json.JSONArray
import org.json.JSONObject

/**
 * 本机资料库存储：SharedPreferences + JSON。
 *
 * 字段与 core 模型一致（LibraryItem / PlaybackProgress / WatchHistoryEntry / UserSettings 的可同步字段）。
 * - 只在应用私有 SharedPreferences 中保存非敏感数据（收藏、历史、进度、设置）；
 * - 不保存任何账号 Cookie / 令牌 / 明文凭据；
 * - 所有读改写通过同一把锁串行化，避免并发写丢更新；
 * - JSON 损坏或字段类型异常时回退为空集并记录警告日志，不崩溃。
 *
 * 注意：本机持久化不等于 HongGuo Sync（P10）；跨设备同步尚未启用。
 * 下载任务（DownloadTask）的落盘与 SAF 目录授权属于后续阶段，本存储只保留状态枚举的序列化辅助。
 */
class LibraryStore(context: Context) {

    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val lock = Any()

    private var loaded = false
    private val library = LinkedHashMap<String, LibraryItem>()
    private val progressByKey = LinkedHashMap<String, PlaybackProgress>()
    private var history: MutableList<WatchHistoryEntry> = ArrayList()
    private var settings: UserSettings = SettingsRules.DEFAULT_SETTINGS

    // ---------- 读取 ----------

    fun libraryItems(): List<LibraryItem> = synchronized(lock) {
        ensureLoaded()
        library.values.sortedByDescending { it.updatedAt }
    }

    fun favorites(): List<LibraryItem> = libraryItems().filter { it.favorite && !it.tombstone }

    fun progressFor(seriesId: String, vid: String): PlaybackProgress? = synchronized(lock) {
        ensureLoaded()
        progressByKey[EntityIds.episodeKey(seriesId, vid)]
    }

    /** 该剧最近一次更新的播放进度（用于「继续播放」）。 */
    fun latestProgressFor(seriesId: String): PlaybackProgress? = synchronized(lock) {
        ensureLoaded()
        progressByKey.values.filter { it.seriesId == seriesId }.maxByOrNull { it.updatedAt }
    }

    fun historyEntries(): List<WatchHistoryEntry> = synchronized(lock) {
        ensureLoaded()
        history.sortedByDescending { it.lastPlayedAt }
    }

    fun settings(): UserSettings = synchronized(lock) {
        ensureLoaded()
        settings
    }

    // ---------- 写入 ----------

    /** 切换收藏（不存在则新建）；不修改入参模型。 */
    fun toggleFavorite(
        seriesId: String,
        title: String = "",
        coverUrl: String = "",
        now: Long = System.currentTimeMillis(),
    ): LibraryItem = synchronized(lock) {
        ensureLoaded()
        val existing = library[seriesId]
        val next = if (existing == null) {
            LibraryItem(
                seriesId = seriesId,
                title = title,
                coverUrl = coverUrl,
                favorite = true,
                followed = false,
                managed = false,
                tombstone = false,
                updatedAt = now,
            )
        } else {
            existing.copy(
                title = title.ifBlank { existing.title },
                coverUrl = coverUrl.ifBlank { existing.coverUrl },
                favorite = !existing.favorite,
                tombstone = false,
                updatedAt = now,
            )
        }
        library[seriesId] = next
        persistLibrary()
        next
    }

    /**
     * 写入播放进度，并同步更新剧级观看记录（最近观看的分集）。
     * 同一分集覆盖写入；剧级记录只保留最近一条（lastVid / lastVidIndex / lastPlayedAt）。
     */
    fun recordProgress(progress: PlaybackProgress) {
        synchronized(lock) {
            ensureLoaded()
            val key = EntityIds.episodeKey(progress.seriesId, progress.vid)
            val previous = progressByKey[key]
            // 不允许把已完成整集回退为未完成（除显式重置）；时长未知时沿用已记录时长，避免被 0 覆盖。
            val normalized = when {
                progress.intent == PlaybackIntent.RESET -> progress
                previous != null && previous.completed && !progress.completed ->
                    progress.copy(completed = true, durationSec = if (progress.durationSec > 0.0) progress.durationSec else previous.durationSec)
                previous != null && progress.durationSec <= 0.0 && previous.durationSec > 0.0 ->
                    progress.copy(durationSec = previous.durationSec)
                else -> progress
            }
            progressByKey[key] = normalized
            persistProgress()

            val existingIndex = history.indexOfFirst { it.seriesId == progress.seriesId }
            val entry = WatchHistoryEntry(
                seriesId = progress.seriesId,
                lastVid = progress.vid,
                lastVidIndex = progress.vidIndex,
                lastPlayedAt = progress.updatedAt,
                progress = progress.positionSec,
                source = "local",
            )
            if (existingIndex >= 0) history[existingIndex] = entry else history.add(entry)
            persistHistory()
        }
    }

    /** 应用设置补丁（只允许白名单内合法字段），返回新设置。 */
    fun updateSettings(patch: Map<String, Any?>): UserSettings = synchronized(lock) {
        ensureLoaded()
        settings = SettingsRules.applyPatch(settings, patch)
        persistSettings()
        settings
    }

    /** 写入设备本地设置（不同步）；仅接受 SettingsRules.DEVICE_LOCAL_KEYS 白名单。 */
    fun updateDeviceLocal(key: String, value: String?): UserSettings = synchronized(lock) {
        ensureLoaded()
        settings = SettingsRules.withDeviceLocal(settings, key, value)
        persistSettings()
        settings
    }

    // ---------- 加载与容错 ----------

    private fun ensureLoaded() {
        if (loaded) return
        try {
            parseLibrary(prefs.getString(KEY_LIBRARY, null)).forEach { library[it.seriesId] = it }
            parseProgress(prefs.getString(KEY_PROGRESS, null)).forEach { progressByKey[EntityIds.episodeKey(it.seriesId, it.vid)] = it }
            history = parseHistory(prefs.getString(KEY_HISTORY, null)).toMutableList()
            settings = parseSettings(prefs.getString(KEY_SETTINGS, null))
        } catch (error: Exception) {
            // 损坏数据回退为空集：不崩溃，也不静默覆盖原始字符串之外的任何东西。
            Log.w(TAG, "本机资料库数据读取失败，已回退为空集：${error.javaClass.simpleName}")
            library.clear()
            progressByKey.clear()
            history = ArrayList()
            settings = SettingsRules.DEFAULT_SETTINGS
        }
        loaded = true
    }

    private fun parseLibrary(raw: String?): List<LibraryItem> = runCatching {
        val array = JSONArray(raw ?: "[]")
        (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            val seriesId = item.optString("seriesId", "")
            if (seriesId.isBlank()) return@mapNotNull null
            LibraryItem(
                seriesId = seriesId,
                title = item.optString("title", ""),
                coverUrl = item.optString("coverUrl", ""),
                favorite = item.optBoolean("favorite", false),
                followed = item.optBoolean("followed", false),
                managed = item.optBoolean("managed", false),
                tombstone = item.optBoolean("tombstone", false),
                updatedAt = item.optLong("updatedAt", 0L),
            )
        }
    }.getOrElse {
        Log.w(TAG, "收藏 JSON 损坏，已回退为空集")
        emptyList()
    }

    private fun parseProgress(raw: String?): List<PlaybackProgress> = runCatching {
        val array = JSONArray(raw ?: "[]")
        (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            val seriesId = item.optString("seriesId", "")
            val vid = item.optString("vid", "")
            if (seriesId.isBlank() || vid.isBlank()) return@mapNotNull null
            PlaybackProgress(
                seriesId = seriesId,
                vid = vid,
                vidIndex = item.optInt("vidIndex", 0),
                positionSec = item.optDouble("positionSec", 0.0).finiteOrZero(),
                durationSec = item.optDouble("durationSec", 0.0).finiteOrZero(),
                completed = item.optBoolean("completed", false),
                intent = PlaybackIntent.fromWire(item.optString("intent", "sample")),
                resetGeneration = item.optInt("resetGeneration", 0).coerceAtLeast(0),
                updatedAt = item.optLong("updatedAt", 0L),
                updatedBy = item.optString("updatedBy", ""),
            )
        }
    }.getOrElse {
        Log.w(TAG, "播放进度 JSON 损坏，已回退为空集")
        emptyList()
    }

    private fun parseHistory(raw: String?): List<WatchHistoryEntry> = runCatching {
        val array = JSONArray(raw ?: "[]")
        (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            val seriesId = item.optString("seriesId", "")
            if (seriesId.isBlank()) return@mapNotNull null
            WatchHistoryEntry(
                seriesId = seriesId,
                lastVid = item.optString("lastVid", ""),
                lastVidIndex = item.optInt("lastVidIndex", 0),
                lastPlayedAt = item.optLong("lastPlayedAt", 0L),
                progress = item.optDouble("progress", 0.0).finiteOrZero(),
                source = item.optString("source", "local"),
            )
        }
    }.getOrElse {
        Log.w(TAG, "观看记录 JSON 损坏，已回退为空集")
        emptyList()
    }

    private fun parseSettings(raw: String?): UserSettings {
        if (raw.isNullOrBlank()) return SettingsRules.DEFAULT_SETTINGS
        return runCatching {
            val json = JSONObject(raw)
            // 只把白名单字段交给 applyPatch，设备本地字段单独还原。
            val syncable = JSONObject()
            for (key in listOf("locale", "theme", "playback", "downloads", "notifications")) {
                val value = json.opt(key)
                if (value != null && value != JSONObject.NULL) syncable.put(key, value)
            }
            val patch = LinkedHashMap<String, Any?>()
            patch["locale"] = syncable.optString("locale", "zh-CN")
            patch["theme"] = syncable.optString("theme", "system")
            syncable.optJSONObject("playback")?.let { playback ->
                patch["playback"] = linkedMapOf<String, Any?>(
                    "autoNext" to playback.optBoolean("autoNext", true),
                    "defaultQuality" to playback.optString("defaultQuality", "auto"),
                    "volume" to playback.optDouble("volume", 1.0).toFloat(),
                )
            }
            syncable.optJSONObject("downloads")?.let { downloads ->
                patch["downloads"] = linkedMapOf<String, Any?>("quality" to downloads.optString("quality", "auto"))
            }
            syncable.optJSONObject("notifications")?.let { notifications ->
                patch["notifications"] = linkedMapOf<String, Any?>("enabled" to notifications.optBoolean("enabled", true))
            }
            var restored = SettingsRules.applyPatch(SettingsRules.DEFAULT_SETTINGS, patch)
            json.optJSONObject("deviceLocal")?.let { local ->
                for (key in SettingsRules.DEVICE_LOCAL_KEYS) {
                    if (local.has(key)) restored = SettingsRules.withDeviceLocal(restored, key, local.optString(key, ""))
                }
            }
            restored
        }.getOrElse {
            Log.w(TAG, "设置 JSON 损坏，已回退为默认设置")
            SettingsRules.DEFAULT_SETTINGS
        }
    }

    // ---------- 写盘 ----------

    private fun persistLibrary() {
        val array = JSONArray()
        for (item in library.values) {
            array.put(
                JSONObject()
                    .put("seriesId", item.seriesId)
                    .put("title", item.title)
                    .put("coverUrl", item.coverUrl)
                    .put("favorite", item.favorite)
                    .put("followed", item.followed)
                    .put("managed", item.managed)
                    .put("tombstone", item.tombstone)
                    .put("updatedAt", item.updatedAt),
            )
        }
        prefs.edit().putString(KEY_LIBRARY, array.toString()).apply()
    }

    private fun persistProgress() {
        val array = JSONArray()
        for (item in progressByKey.values) {
            array.put(
                JSONObject()
                    .put("seriesId", item.seriesId)
                    .put("vid", item.vid)
                    .put("vidIndex", item.vidIndex)
                    .put("positionSec", item.positionSec)
                    .put("durationSec", item.durationSec)
                    .put("completed", item.completed)
                    .put("intent", item.intent.wire)
                    .put("resetGeneration", item.resetGeneration)
                    .put("updatedAt", item.updatedAt)
                    .put("updatedBy", item.updatedBy),
            )
        }
        prefs.edit().putString(KEY_PROGRESS, array.toString()).apply()
    }

    private fun persistHistory() {
        val array = JSONArray()
        for (item in history) {
            array.put(
                JSONObject()
                    .put("seriesId", item.seriesId)
                    .put("lastVid", item.lastVid)
                    .put("lastVidIndex", item.lastVidIndex)
                    .put("lastPlayedAt", item.lastPlayedAt)
                    .put("progress", item.progress)
                    .put("source", item.source),
            )
        }
        prefs.edit().putString(KEY_HISTORY, array.toString()).apply()
    }

    private fun persistSettings() {
        val json = JSONObject()
        json.put("schemaVersion", settings.schemaVersion)
        json.put("locale", settings.locale)
        json.put("theme", settings.theme)
        json.put(
            "playback",
            JSONObject()
                .put("autoNext", settings.playback.autoNext)
                .put("defaultQuality", settings.playback.defaultQuality)
                .put("volume", settings.playback.volume.toDouble()),
        )
        json.put("downloads", JSONObject().put("quality", settings.downloads.quality))
        json.put("notifications", JSONObject().put("enabled", settings.notifications.enabled))
        if (settings.deviceLocal.isNotEmpty()) {
            val local = JSONObject()
            for ((key, value) in settings.deviceLocal) {
                if (key in SettingsRules.DEVICE_LOCAL_KEYS) local.put(key, value)
            }
            json.put("deviceLocal", local)
        }
        prefs.edit().putString(KEY_SETTINGS, json.toString()).apply()
    }

    companion object {
        @Volatile
        private var sharedInstance: LibraryStore? = null
        private val sharedLock = Any()

        private const val TAG = "LibraryStore"
        const val PREFS_NAME = "hongguo_library"
        const val KEY_LIBRARY = "library_v1"
        const val KEY_PROGRESS = "progress_v1"
        const val KEY_HISTORY = "history_v1"
        const val KEY_SETTINGS = "settings_v1"

        /** UI 与 MediaSessionService 共用同一内存实例，避免两个 stale JSON cache 互相覆盖。 */
        fun shared(context: Context): LibraryStore {
            sharedInstance?.let { return it }
            return synchronized(sharedLock) {
                sharedInstance ?: LibraryStore(context.applicationContext).also { sharedInstance = it }
            }
        }

        private fun Double.finiteOrZero(): Double = if (this.isFinite()) this else 0.0

        /** 预留：下载任务状态以 wire 字符串形式持久化（下载实现后续接入 SAF / 前台服务）。 */
        fun downloadStatusWire(status: DownloadStatus): String = status.wire
    }
}
