package com.hongguo.core

import kotlin.math.round

/**
 * 设置规则：默认值、可同步/设备本地白名单、白名单内的补丁应用与归一化。
 * 与 JS `src/core/settings.mjs`（已落地的实现）对齐：
 * - SYNCABLE_KEYS 顺序与 JS SYNCABLE_SETTING_KEYS 一致；
 * - DEVICE_LOCAL_KEYS 与 JS DEVICE_LOCAL_SETTING_KEYS 一致（不同步、补丁中忽略且不报错）；
 * - 归一化：theme/quality 去空白并转小写；volume 限 0..1 并四舍五入到 3 位小数；locale 按 BCP-47 风格归一化；
 * - 补丁读取顺序：嵌套字段优先于扁平点分键（与 JS readField 一致）。
 */
object SettingsRules {
    const val SETTINGS_SCHEMA_VERSION: Int = 1

    /** 默认设置（不可变 data class 实例）。 */
    val DEFAULT_SETTINGS: UserSettings = UserSettings()

    /** 允许进入同步载荷的白名单键（点分路径，顺序即 JS SYNCABLE_SETTING_KEYS 顺序）。 */
    val SYNCABLE_KEYS: List<String> = listOf(
        "locale",
        "theme",
        "playback.autoNext",
        "playback.defaultQuality",
        "playback.volume",
        "downloads.quality",
        "notifications.enabled",
    )

    /** 设备本地键：不同步、不报错、补丁中直接忽略。 */
    val DEVICE_LOCAL_KEYS: List<String> = listOf(
        "proxy",
        "downloadDirectory",
        "windowBounds",
        "closeToTray",
        "gpuSafeMode",
        "zoomFactor",
        "trayEnabled",
        "deviceLocal",
    )

    /** 受支持的主题取值（与 JS SUPPORTED_THEMES 一致）。 */
    val ALLOWED_THEMES: List<String> = listOf("system", "light", "dark")

    /** 受支持的清晰度取值（与 JS SUPPORTED_QUALITIES 一致）。 */
    val ALLOWED_QUALITIES: List<String> = listOf("auto", "1080p", "720p", "480p", "360p")

    /** 补丁校验结果。 */
    data class PatchValidation(val valid: Boolean, val errors: List<String>)

    // ---------- 归一化（非法返回 null；与 JS normalize* 函数对齐） ----------

    /** 归一化主题：去空白 + 小写；非法返回 null。 */
    fun normalizeTheme(value: Any?): String? {
        if (value !is String) return null
        val text = value.trim().lowercase()
        return if (text in ALLOWED_THEMES) text else null
    }

    /** 归一化清晰度：去空白 + 小写（如 "720P" -> "720p"）；非法返回 null。 */
    fun normalizeQuality(value: Any?): String? {
        if (value !is String) return null
        val text = value.trim().lowercase()
        return if (text in ALLOWED_QUALITIES) text else null
    }

    /** 归一化音量：有限数且在 0..1，四舍五入到 3 位小数；非法返回 null。 */
    fun normalizeVolume(value: Any?): Float? {
        if (value !is Number) return null
        val number = value.toDouble()
        if (!number.isFinite() || number < 0.0 || number > 1.0) return null
        return (round(number * 1000.0) / 1000.0).toFloat()
    }

    private val LOCALE_LANGUAGE = Regex("^[a-z]{2,3}$")
    private val LOCALE_PART = Regex("^[a-z0-9]{2,8}$", RegexOption.IGNORE_CASE)
    private val LOCALE_ALPHA2 = Regex("^[a-z]{2}$", RegexOption.IGNORE_CASE)
    private val LOCALE_ALPHA4 = Regex("^[a-z]{4}$", RegexOption.IGNORE_CASE)
    private val LOCALE_FULL = Regex("^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$", RegexOption.IGNORE_CASE)

    /** 归一化 locale（如 "zh-cn" -> "zh-CN"、"zh_CN" -> "zh-CN"）；非法返回 null。 */
    fun normalizeLocale(value: Any?): String? {
        if (value !is String) return null
        val text = value.trim().replace('_', '-')
        if (text.isEmpty() || text.length > 35) return null
        val parts = text.split('-')
        val language = parts[0].lowercase()
        if (!LOCALE_LANGUAGE.matches(language)) return null
        val rest = ArrayList<String>()
        for ((index, part) in parts.drop(1).withIndex()) {
            if (!LOCALE_PART.matches(part)) return null
            rest.add(
                when {
                    index == 0 && LOCALE_ALPHA2.matches(part) -> part.uppercase()
                    index == 0 && LOCALE_ALPHA4.matches(part) -> part[0].uppercase() + part.substring(1).lowercase()
                    else -> part.uppercase()
                },
            )
        }
        val normalized = (listOf(language) + rest).joinToString("-")
        return if (LOCALE_FULL.matches(normalized)) normalized else null
    }

    /**
     * 把补丁（允许嵌套 Map 或点分扁平键）归一化为点分键的扁平表。
     * 同名时嵌套字段覆盖扁平键（与 JS readField 的优先级一致）；未知键保留，由白名单过滤。
     */
    fun flattenPatch(patch: Map<String, Any?>): Map<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        for ((key, value) in patch) {
            if (value !is Map<*, *> || isLeafSettingKey(key)) out[key] = value
        }
        for ((key, value) in patch) {
            if (value is Map<*, *> && !isLeafSettingKey(key)) {
                for ((childKey, childValue) in value) {
                    if (childKey is String) out["$key.$childKey"] = childValue
                }
            }
        }
        return out
    }

    private fun isLeafSettingKey(key: String): Boolean = key == "deviceLocal" || key == "metadata"

    /** 校验补丁：只对白名单键检查类型与取值；未知/设备本地键不视为错误（忽略）。 */
    fun validatePatch(patch: Map<String, Any?>): PatchValidation {
        val errors = ArrayList<String>()
        val flat = flattenPatch(patch)
        for ((key, value) in flat) {
            if (key !in SYNCABLE_KEYS) continue
            val error = validateValue(key, value)
            if (error != null) errors.add(error)
        }
        return PatchValidation(errors.isEmpty(), errors)
    }

    private fun validateValue(key: String, value: Any?): String? = when (key) {
        "locale" -> if (normalizeLocale(value) != null) null else "locale 必须是有效的 BCP-47 风格语言标签"
        "theme" -> if (normalizeTheme(value) != null) null else "theme 必须是 system/light/dark 之一"
        "playback.autoNext" -> if (value is Boolean) null else "playback.autoNext 必须是布尔值"
        "playback.defaultQuality" -> if (normalizeQuality(value) != null) null else "playback.defaultQuality 不是受支持的质量值"
        "playback.volume" -> if (normalizeVolume(value) != null) null else "playback.volume 必须是 0..1 之间的有限数"
        "downloads.quality" -> if (normalizeQuality(value) != null) null else "downloads.quality 不是受支持的质量值"
        "notifications.enabled" -> if (value is Boolean) null else "notifications.enabled 必须是布尔值"
        else -> null
    }

    /**
     * 应用设置补丁：只应用白名单内且合法的字段（按归一化后的值落库）；未知/设备本地字段忽略；
     * 不修改入参，返回新对象。
     */
    fun applyPatch(current: UserSettings, patch: Map<String, Any?>): UserSettings {
        val flat = flattenPatch(patch)
        var next = current
        for ((key, value) in flat) {
            if (key !in SYNCABLE_KEYS) continue
            if (validateValue(key, value) != null) continue
            next = when (key) {
                "locale" -> next.copy(locale = normalizeLocale(value) ?: next.locale)
                "theme" -> next.copy(theme = normalizeTheme(value) ?: next.theme)
                "playback.autoNext" -> next.copy(playback = next.playback.copy(autoNext = value as Boolean))
                "playback.defaultQuality" -> next.copy(
                    playback = next.playback.copy(defaultQuality = normalizeQuality(value) ?: next.playback.defaultQuality),
                )

                "playback.volume" -> next.copy(
                    playback = next.playback.copy(volume = normalizeVolume(value) ?: next.playback.volume),
                )

                "downloads.quality" -> next.copy(
                    downloads = next.downloads.copy(quality = normalizeQuality(value) ?: next.downloads.quality),
                )

                "notifications.enabled" -> next.copy(notifications = next.notifications.copy(enabled = value as Boolean))
                else -> next
            }
        }
        return next
    }

    /** 仅提取可同步白名单字段（嵌套新对象），不包含 deviceLocal / metadata / 未知字段。 */
    fun pickSyncable(settings: UserSettings): Map<String, Any?> = linkedMapOf(
        "locale" to settings.locale,
        "theme" to settings.theme,
        "playback" to linkedMapOf(
            "autoNext" to settings.playback.autoNext,
            "defaultQuality" to settings.playback.defaultQuality,
            "volume" to settings.playback.volume,
        ),
        "downloads" to linkedMapOf(
            "quality" to settings.downloads.quality,
        ),
        "notifications" to linkedMapOf(
            "enabled" to settings.notifications.enabled,
        ),
    )

    /** 取出设备本地设置（不进入同步载荷）。 */
    fun pickDeviceLocal(settings: UserSettings): Map<String, String> = settings.deviceLocal.toMap()

    /** 写入单个设备本地设置（仅本机持久化用；不在白名单的键直接忽略）。 */
    fun withDeviceLocal(settings: UserSettings, key: String, value: String?): UserSettings {
        if (key !in DEVICE_LOCAL_KEYS) return settings
        val next = settings.deviceLocal.toMutableMap()
        if (value == null) next.remove(key) else next[key] = value
        return settings.copy(deviceLocal = next)
    }
}
