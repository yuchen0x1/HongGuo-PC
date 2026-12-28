package com.hongguo.automotive

/**
 * 车辆行驶状态（仅表达安全门关心的三态；UNKNOWN 视同不可用）。
 */
enum class DrivingState {
    PARKED,
    MOVING,
    UNKNOWN,
}

/**
 * 行驶状态与 UX 限制来源抽象。
 *
 * 真实实现需通过 Android Automotive 平台提供的车辆状态 / UX Restrictions 能力接入
 * （例如车载 UX 限制状态与车辆运动状态），但本仓库当前环境无法编译验证，也不在此伪造具体平台 API 名称；
 * 接入点与权限声明留待政策/类别/OEM 审核与实际 SDK 验证后补充。
 */
interface DrivingStateSource {
    /** 当前车辆行驶状态。 */
    fun currentDrivingState(): DrivingState

    /** 平台 UX 限制（驾驶限制/乘客限制等）是否处于激活状态。 */
    fun isUxRestricted(): Boolean
}

/**
 * 车载安全门（纯逻辑，可 JVM 单测）：
 *
 * - 只有**明确驻车（PARKED）且未被 UX 限制**时，才允许进入视频界面：`parkingAllowed == true`；
 * - 其余状态（MOVING / UNKNOWN / 任意 UX 限制激活）一律禁止视频，并应触发暂停；
 * - 禁止媒体键在受限状态下恢复播放：`canResumeByMediaKey == false`（行驶中/受限时媒体键必须得到 false）。
 *
 * 注意：本类只负责判定，不包含任何播放器实现；机动车辆视频能力是否可用仍取决于政策/类别/ OEM 审核。
 */
object AutomotivePolicy {

    /** 受限（行驶或 UX 限制）状态下，媒体键永远不能恢复播放。 */
    const val MEDIA_KEY_RESUME_WHILE_RESTRICTED: Boolean = false

    /** 语义别名（与上者同值）：受限状态下 `canResumeByMediaKey = false`，媒体键不得恢复播放。 */
    const val CAN_RESUME_BY_MEDIA_KEY_WHILE_RESTRICTED: Boolean = false

    /**
     * 安全门：仅明确驻车且非 UX 限制时允许进入视频界面。
     */
    fun parkingAllowed(drivingState: DrivingState, uxRestricted: Boolean): Boolean =
        drivingState == DrivingState.PARKED && !uxRestricted

    /**
     * 是否必须暂停/禁止播放：与 [parkingAllowed] 互斥。
     * 驻车/行驶状态切换或 UX 限制激活的瞬间应立即调用并暂停正在进行的播放（未来接入播放器时）。
     */
    fun shouldPausePlayback(drivingState: DrivingState, uxRestricted: Boolean): Boolean =
        !parkingAllowed(drivingState, uxRestricted)

    /**
     * 媒体键（方向盘/中控播放键、耳机键等）能否恢复播放：
     * 受限或非驻车状态下必须为 false；仅驻车且未受限时才允许由媒体键恢复。
     */
    fun canResumeByMediaKey(drivingState: DrivingState, uxRestricted: Boolean): Boolean =
        parkingAllowed(drivingState, uxRestricted)

    /** 生成当前应展示的安全状态（供界面选择文案）。 */
    fun describe(drivingState: DrivingState, uxRestricted: Boolean): SafetyUiState =
        if (parkingAllowed(drivingState, uxRestricted)) SafetyUiState.ParkedPlaceholder else SafetyUiState.DrivingPaused
}

/** 车载界面安全状态。 */
enum class SafetyUiState {
    /** 行驶中 / 非驻车 / 未知状态 / UX 限制激活：只显示暂停提示，不提供任何播放入口。 */
    DrivingPaused,

    /** 驻车且未受限：仅显示「驻车视频能力待政策/类别审核接入」占位（本版本无播放器实现）。 */
    ParkedPlaceholder,
}

/**
 * 占位实现：永远返回「未知 + UX 限制激活」——即默认禁止，绝不误放行。
 *
 * TODO(policy/ux)：在政策与类别评估通过后，通过平台车辆状态与 UX Restrictions 回调实现本接口，
 * 并在状态变化时通知界面（驻车 -> 受限 立即暂停；受限 -> 驻车 仍不得由媒体键自动恢复）。
 */
class PlaceholderDrivingStateSource : DrivingStateSource {
    override fun currentDrivingState(): DrivingState = DrivingState.UNKNOWN

    override fun isUxRestricted(): Boolean = true
}
