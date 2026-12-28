package com.hongguo.core

import kotlin.math.max
import kotlin.math.min
import kotlin.math.round

/**
 * 播放规则：下一集选择与续播位置计算。
 * 与 JS `src/core/playback.mjs`（已落地的实现）对齐：
 * - pickNextEpisode：按 vidIndex 排序（并列按 vid 字符串，再按原顺序），不按字符串整体排序；
 *   autoNext=false 返回 null；
 * - computeResumePosition / resumePosition：无进度或 completed -> 0；否则 positionSec 取非负值，
 *   在已知时长（优先参数 durationSec>0，其次进度记录的 durationSec）时裁剪到 [0, duration-1]，
 *   最后四舍五入到 0.1 秒（Math.round(position * 10) / 10）。
 */
object PlaybackRules {

    /** 按 vidIndex 升序（并列时按 vid 字符串稳定排序，避免顺序不确定）。 */
    fun sortEpisodes(episodes: List<Episode>): List<Episode> =
        episodes.sortedWith(compareBy<Episode> { it.vidIndex }.thenBy { it.vid })

    /**
     * 选择当前分集的下一集。
     * @param episodes 剧集分集列表（可乱序）
     * @param currentVid 当前播放的 vid
     * @param autoNext 自动连播开关；关闭时返回 null
     * @return 下一集；已是最后一集、autoNext 关闭或找不到当前分集时返回 null
     */
    fun pickNextEpisode(episodes: List<Episode>, currentVid: String, autoNext: Boolean = true): Episode? {
        if (!autoNext) return null
        if (currentVid.isEmpty()) return null
        val ordered = sortEpisodes(episodes)
        val index = ordered.indexOfFirst { it.vid == currentVid }
        if (index < 0) return null
        return ordered.getOrNull(index + 1)
    }

    /** 选择上一集（UI 控制用；与 next 规则对称）。 */
    fun pickPreviousEpisode(episodes: List<Episode>, currentVid: String): Episode? {
        if (currentVid.isEmpty()) return null
        val ordered = sortEpisodes(episodes)
        val index = ordered.indexOfFirst { it.vid == currentVid }
        if (index <= 0) return null
        return ordered[index - 1]
    }

    /**
     * 续播位置（秒），与 JS `computeResumePosition(progress, { durationSec? })` 对齐：
     * - 无进度或 completed -> 0；
     * - 时长：显式 durationSec（>0 且有限）优先，否则取进度记录里的 durationSec；
     * - 时长已知（>0）时 positionSec 裁剪到 [0, max(0, duration-1)]；时长未知时仅保证非负；
     * - 结果四舍五入到 0.1 秒（与 JS Math.round(position * 10) / 10 一致）。
     */
    fun resumePosition(progress: PlaybackProgress?, durationSec: Double? = null): Double {
        if (progress == null) return 0.0
        if (progress.completed) return 0.0
        val explicitDuration = if (durationSec != null && durationSec.isFinite() && durationSec > 0.0) durationSec else 0.0
        val recordedDuration = if (progress.durationSec.isFinite() && progress.durationSec > 0.0) progress.durationSec else 0.0
        val duration = if (explicitDuration > 0.0) explicitDuration else recordedDuration
        var position = if (progress.positionSec.isFinite() && progress.positionSec > 0.0) progress.positionSec else 0.0
        if (duration > 0.0) position = min(position, max(0.0, duration - 1.0))
        position = max(0.0, position)
        val rounded = round(position * 10.0) / 10.0
        return if (rounded.isFinite()) rounded else 0.0
    }

    /** 与 JS `computeResumePosition(progress, { durationSec? })` 同名的便捷入口。 */
    fun computeResumePosition(progress: PlaybackProgress?, durationSec: Double? = null): Double =
        resumePosition(progress, durationSec)

    /** 播放到末尾的完成判定（供本机记录进度时使用；留 1 秒容差）。 */
    fun isCompleted(positionSec: Double, durationSec: Double): Boolean =
        durationSec > 0.0 && positionSec >= durationSec - 1.0
}
