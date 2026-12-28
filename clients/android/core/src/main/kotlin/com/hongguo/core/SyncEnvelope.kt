package com.hongguo.core

/**
 * 同步信封与确定性排序辅助（Kotlin 版，已对齐 JS `src/core/sync/protocol.mjs` 的基础规则）。
 *
 * 对齐范围（与 JS `src/core/sync/protocol.mjs` 同名函数语义一致；规则版本 SYNC_PROTOCOL_RULES_VERSION = 1.0）：
 * - `validateChange`：协议版本格式（非空、<=32 字符；可选要求受支持主版本）、opId（非空、<=200）、
 *   entity 白名单、entityId 形状与实体一致性（`parseEntityId` 同规则：`:` 分隔、片段 1-160 且不含空白/冒号、
 *   总长 <=200）、baseVersion 非负整数、updatedAt 有限数、deviceId 非空；客户端载荷不携带 dataVersion；
 * - `normalizeUpdatedAt`：无效/<=0 -> 0；大于 now+skew -> now；否则原值；
 * - `compareOps`：总排序 `(updatedAt, deviceId, opId)` 升序（Kotlin 字符串比较为 UTF-16 码元字典序，与 JS 一致），较大者胜。
 *
 * 尚未移植（以 JS `src/core/sync/conflict.mjs` 与 conformance 夹具为准，后续补齐并加 JVM 测试）：
 * - 库收藏逐字段合并、进度代际/意图优先级、观看历史代际并集、墓碑与重新添加、下载元数据 owner 限制等完整冲突裁决；
 * - 协议版本协商（negotiateProtocol，N/N-1 交集）。
 * 在补齐之前，Android 端不得宣称“同步已实现”（HongGuo Sync 属 P10）。
 */
object SyncEnvelope {
    const val SYNC_PROTOCOL_VERSION: String = CoreVersion.SYNC_PROTOCOL_VERSION
    const val MAX_FUTURE_SKEW_MS: Long = 5 * 60 * 1000L
    const val ENTITY_ID_MAX_LENGTH: Int = 200
    const val OP_ID_MAX_LENGTH: Int = 200
    const val PROTOCOL_VERSION_MAX_LENGTH: Int = 32
    const val ID_TOKEN_MAX_LENGTH: Int = 160

    /** 已知同步实体名（与 JS SYNC_ENTITIES 顺序一致）。 */
    val ENTITIES: List<String> = listOf(
        "library",
        "playbackProgress",
        "resumePointer",
        "watch",
        "settings",
        "device",
        "download",
    )

    private val ID_TOKEN = Regex("^[^\\s:]{1,$ID_TOKEN_MAX_LENGTH}$")
    private val PROTOCOL_VERSION_PATTERN = Regex("^(\\d{1,6})\\.(\\d{1,6})$")

    /** 校验结果（errors 为稳定的机器可读错误码，便于与 JS 夹具比对）。 */
    data class ValidationResult(val valid: Boolean, val errors: List<String>)

    private fun isIdToken(value: String): Boolean = ID_TOKEN.matches(value)

    // ---------- 实体 ID 解析（与 JS parseEntityId 同规则） ----------

    /**
     * 解析 entityId 并返回对应实体名；形状不合法返回 null。
     * - `library:<seriesId>`
     * - `series:<seriesId>:episode:<vid>` -> playbackProgress
     * - `series:<seriesId>:resume` -> resumePointer
     * - `watch:<seriesId>:<vid>`
     * - `settings:user`
     * - `device:<deviceId>`
     * - `download:<ownerDeviceId>:<taskId>`
     */
    fun parseEntityId(entityId: String): String? {
        if (entityId.isEmpty() || entityId.length > ENTITY_ID_MAX_LENGTH) return null
        val parts = entityId.split(':')
        return when {
            parts.size == 2 && parts[0] == "library" && isIdToken(parts[1]) -> "library"
            parts.size == 4 && parts[0] == "series" && parts[2] == "episode" && isIdToken(parts[1]) && isIdToken(parts[3]) -> "playbackProgress"
            parts.size == 3 && parts[0] == "series" && parts[2] == "resume" && isIdToken(parts[1]) -> "resumePointer"
            parts.size == 3 && parts[0] == "watch" && isIdToken(parts[1]) && isIdToken(parts[2]) -> "watch"
            parts.size == 2 && parts[0] == "settings" && parts[1] == "user" -> "settings"
            parts.size == 2 && parts[0] == "device" && isIdToken(parts[1]) -> "device"
            parts.size == 3 && parts[0] == "download" && isIdToken(parts[1]) && isIdToken(parts[2]) -> "download"
            else -> null
        }
    }

    /** 实体与其 entityId 是否一致（与 JS entityIdMatchesEntity 一致）。 */
    fun entityIdMatchesEntity(entity: String, entityId: String): Boolean = parseEntityId(entityId) == entity

    // ---------- 时间规范化与总排序 ----------

    /**
     * 规范化客户端时间：无效（<=0）-> 0；大于 now + maxFutureSkewMs -> now；否则原值。
     * 与 JS normalizeUpdatedAt 对齐（now 为可信当前时间；now<=0 时正时间将按上限 now 钳制）。
     */
    fun normalizeUpdatedAt(
        updatedAt: Long,
        now: Long,
        maxFutureSkewMs: Long = MAX_FUTURE_SKEW_MS,
    ): Long {
        if (updatedAt <= 0L) return 0L
        val skew = if (maxFutureSkewMs >= 0L) maxFutureSkewMs else MAX_FUTURE_SKEW_MS
        val safeNow = if (now > 0L) now else 0L
        val upperBound = if (safeNow > Long.MAX_VALUE - skew) Long.MAX_VALUE else safeNow + skew
        return if (updatedAt > upperBound) safeNow else updatedAt
    }

    // ---------- 协议版本 ----------

    /** 是否受支持的同步主版本（当前仅主版本 1，同主版本内次版本按加法兼容）。 */
    fun isSupportedProtocolVersion(protocolVersion: String): Boolean {
        val match = PROTOCOL_VERSION_PATTERN.matchEntire(protocolVersion.trim()) ?: return false
        val major = match.groupValues[1].toIntOrNull() ?: return false
        return major == 1
    }

    // ---------- 变更校验 ----------

    /**
     * 校验单条 SyncChange 的基本合法性（与 JS validateChange 默认模式对齐）。
     * @param requireSupportedProtocol true 时额外要求协议主版本受支持（JS 侧对应 negotiateProtocol，默认 false 仅校验格式）
     * 说明：Kotlin 的 SyncChange 不包含 dataVersion 字段，因此天然满足“客户端载荷不携带 dataVersion”。
     */
    fun validateChange(change: SyncChange, requireSupportedProtocol: Boolean = false): ValidationResult {
        val errors = ArrayList<String>()
        if (change.protocolVersion.isBlank() || change.protocolVersion.length > PROTOCOL_VERSION_MAX_LENGTH || !PROTOCOL_VERSION_PATTERN.matches(change.protocolVersion.trim())) {
            errors.add("PROTOCOL_VERSION_INVALID")
        } else if (requireSupportedProtocol && !isSupportedProtocolVersion(change.protocolVersion)) {
            errors.add("PROTOCOL_VERSION_UNSUPPORTED")
        }
        if (change.opId.isBlank() || change.opId.length > OP_ID_MAX_LENGTH) errors.add("OP_ID_INVALID")
        val entityOk = change.entity in ENTITIES
        if (!entityOk) errors.add("ENTITY_INVALID")
        val parsedEntity = parseEntityId(change.entityId)
        if (parsedEntity == null) {
            errors.add("ENTITY_ID_INVALID")
        } else if (entityOk && parsedEntity != change.entity) {
            errors.add("ENTITY_ID_MISMATCH")
        }
        if (change.baseVersion < 0) errors.add("BASE_VERSION_INVALID")
        if (change.deviceId.isBlank()) errors.add("DEVICE_ID_INVALID")
        return ValidationResult(errors.isEmpty(), errors)
    }

    /**
     * 总排序比较：`(updatedAt, deviceId, opId)` 升序，返回值 > 0 表示 a 胜出（更大）。
     * 入参的 updatedAt 应已通过 normalizeUpdatedAt 规范化（JS compareOps 同样不重新取 now）。
     */
    fun compareOps(a: SyncChange, b: SyncChange): Int {
        val byTime = a.updatedAt.compareTo(b.updatedAt)
        if (byTime != 0) return byTime
        val byDevice = a.deviceId.compareTo(b.deviceId)
        if (byDevice != 0) return byDevice
        return a.opId.compareTo(b.opId)
    }

    /** 对一组变更按总排序升序排列（不修改入参）。 */
    fun sortOps(changes: List<SyncChange>): List<SyncChange> = changes.sortedWith { a, b -> compareOps(a, b) }

    /** 返回总排序中较大的操作（确定性胜者）。 */
    fun pickWinner(a: SyncChange, b: SyncChange): SyncChange = if (compareOps(a, b) >= 0) a else b

    /**
     * 判断 op 是否因果后继（基于当前实体版本直接更新）。
     * 完整实现还需结合服务端实体当前 dataVersion，此处仅给出基础判断。
     */
    fun isCausalSuccessor(change: SyncChange, currentDataVersion: Int): Boolean =
        change.baseVersion == currentDataVersion
}
