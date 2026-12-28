// HongGuoCore — 播放规则（下一集选择 / 续播位置裁剪）
// 对齐 src/core/playback.mjs 的 pickNextEpisode / computeResumePosition（CONTRACTS §1）。
// 原生移植尚未运行 conformance/ 夹具。
// - 顺序：vidIndex 升序 → vid 字符串升序 → 原数组下标（与 JS sort 的次级键一致）。
// - 续播位置：无进度或已完成 → 0；否则 positionSec 非负化，时长 = 参数 durationSec（>0 时）否则 progress.durationSec，
//   时长 > 0 时裁剪到 [0, max(0, duration-1)]，最后四舍五入保留 1 位小数（对齐 JS Math.round(position*10)/10）。

import Foundation

public enum PlaybackRules {
    /// 按 (vidIndex, vid, 原下标) 升序排列。
    public static func orderedByVidIndex(_ episodes: [Episode]) -> [Episode] {
        return episodes.enumerated()
            .sorted { lhs, rhs in
                if lhs.element.vidIndex != rhs.element.vidIndex {
                    return lhs.element.vidIndex < rhs.element.vidIndex
                }
                if lhs.element.vid != rhs.element.vid {
                    return lhs.element.vid < rhs.element.vid
                }
                return lhs.offset < rhs.offset
            }
            .map { $0.element }
    }

    /// 当前集之后的一集。
    /// - autoNext 为 false 时返回 nil（尊重“自动下一集”设置）；
    /// - 当前 vid 不在列表中，或已是最后一集时返回 nil。
    public static func pickNextEpisode(_ episodes: [Episode], currentVid: String, autoNext: Bool = true) -> Episode? {
        guard autoNext else { return nil }
        let ordered = orderedByVidIndex(episodes)
        guard let index = ordered.firstIndex(where: { $0.vid == currentVid }) else { return nil }
        let nextIndex = index + 1
        guard nextIndex < ordered.count else { return nil }
        return ordered[nextIndex]
    }

    /// 上一集（用于 TV/播放器“上一集”按钮；与 pickNextEpisode 对称的原生辅助，JS 侧暂无同名导出）。
    public static func pickPreviousEpisode(_ episodes: [Episode], currentVid: String) -> Episode? {
        let ordered = orderedByVidIndex(episodes)
        guard let index = ordered.firstIndex(where: { $0.vid == currentVid }), index > 0 else { return nil }
        return ordered[index - 1]
    }

    /// 续播位置（秒），对应 JS computeResumePosition：
    /// - 无进度或 completed → 0；
    /// - positionSec 非有限/负数按 0；
    /// - 时长优先取 durationSec（>0 且有限），否则 progress.durationSec；时长 > 0 时裁剪到 [0, max(0, duration-1)]；
    ///   时长未知（<=0）时保留 positionSec 本身（只保证非负）；
    /// - 返回四舍五入到 1 位小数的秒数。
    public static func resumePosition(progress: PlaybackProgress?, durationSec: Double? = nil) -> Double {
        guard let progress, !progress.completed else { return 0 }
        let rawPosition = progress.positionSec
        var position = (rawPosition.isFinite && rawPosition > 0) ? rawPosition : 0
        let explicitDuration: Double
        if let durationSec, durationSec.isFinite, durationSec > 0 {
            explicitDuration = durationSec
        } else {
            explicitDuration = 0
        }
        let progressDuration = progress.durationSec.isFinite ? max(0, progress.durationSec) : 0
        let duration = explicitDuration > 0 ? explicitDuration : progressDuration
        if duration > 0 {
            position = min(position, max(0, duration - 1))
        }
        position = max(0, position)
        return (position * 10).rounded() / 10
    }

    /// 构造一条“重置进度”记录（intent = reset，resetGeneration + 1，位置 0，未完成）。原生辅助，便于“从头播放”。
    /// 按同步规则：新代际显式 reset 会覆盖旧代际全部进度（含 completed）。
    public static func resetProgress(existing: PlaybackProgress?, seriesId: String, vid: String, vidIndex: Int, now: Double, updatedBy: String, durationSec: Double = 0) -> PlaybackProgress {
        let nextGeneration = (existing?.resetGeneration ?? 0) + 1
        return PlaybackProgress(
            seriesId: seriesId,
            vid: vid,
            vidIndex: vidIndex,
            positionSec: 0,
            durationSec: durationSec.isFinite && durationSec > 0 ? durationSec : (existing?.durationSec ?? 0),
            completed: false,
            intent: .reset,
            resetGeneration: nextGeneration,
            updatedAt: now,
            updatedBy: updatedBy
        )
    }
}
