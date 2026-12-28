package com.hongguo.core

/**
 * 同步实体 ID 生成规则。
 * 字符串格式必须与 JS `src/core/models.mjs` 完全一致（跨语言同步按字符串键比对）：
 * - episodeKey / progressEntityId : `series:<seriesId>:episode:<vid>`
 * - resumePointerEntityId         : `series:<seriesId>:resume`
 * - libraryEntityId               : `library:<seriesId>`
 * - watchEntityId                 : `watch:<seriesId>:<vid>`
 * - settingsEntityId              : `settings:user`
 * - deviceEntityId                : `device:<deviceId>`
 * - downloadEntityId              : `download:<ownerDeviceId>:<taskId>`
 */
object EntityIds {
    const val SETTINGS_ENTITY_ID: String = "settings:user"

    fun episodeKey(seriesId: String, vid: String): String = "series:$seriesId:episode:$vid"

    fun progressEntityId(seriesId: String, vid: String): String = episodeKey(seriesId, vid)

    fun resumePointerEntityId(seriesId: String): String = "series:$seriesId:resume"

    fun libraryEntityId(seriesId: String): String = "library:$seriesId"

    fun watchEntityId(seriesId: String, vid: String): String = "watch:$seriesId:$vid"

    fun settingsEntityId(): String = SETTINGS_ENTITY_ID

    fun deviceEntityId(deviceId: String): String = "device:$deviceId"

    fun downloadEntityId(ownerDeviceId: String, taskId: String): String = "download:$ownerDeviceId:$taskId"
}
