// HongGuoCore — 同步时间归一化与操作总排序
// 对齐 CONTRACTS §4 与 docs/cross-platform-architecture.md §4.3：
//   normalizeUpdatedAt(updatedAt, { now, maxFutureSkewMs = 5 * 60_000 })：
//     无效（非有限/<=0）→ 0；大于 now + skew → now；否则原值。
//   总排序 (normalizedUpdatedAt 升序, deviceId 升序, opId 升序)，较大者胜。
//
// 范围声明：本文件只提供“可确定的总排序原语”。
// 完整的冲突合并（收藏/追剧逐字段合并、watch 代际并集、playback resetGeneration 覆盖与意图优先级、
// 设置逐字段合并、墓碑因果判定、续播指针）尚未在原生侧移植；以 JS 实现（src/core/sync 等）与 conformance/
// 夹具为准，后续逐项移植并补充跨语言一致性验证。原生端不得用本文件的排序代替完整合并规则。

import Foundation

public enum SyncOrdering {
    /// 允许的未来时钟偏差：5 分钟。
    public static let maxFutureSkewMs: Double = 5 * 60_000

    /// 规范化用于并发排序的时间戳（毫秒），对齐 src/core/sync/protocol.mjs normalizeUpdatedAt：
    /// 非数字/非有限 → 0；<= 0 → 0；大于 now + skew → now（now 非有限按 0 处理）；否则原值。
    public static func normalizeUpdatedAt(_ updatedAt: Double, now: Double, maxFutureSkewMs: Double = SyncOrdering.maxFutureSkewMs) -> Double {
        guard updatedAt.isFinite else { return 0 }
        if updatedAt <= 0 { return 0 }
        let safeNow = now.isFinite ? now : 0
        let skew = (maxFutureSkewMs.isFinite && maxFutureSkewMs >= 0) ? maxFutureSkewMs : SyncOrdering.maxFutureSkewMs
        if updatedAt > safeNow + skew { return safeNow }
        return updatedAt
    }

    /// 两个同步操作的总排序比较：
    /// - `.orderedAscending`：a 较小（b 胜）
    /// - `.orderedDescending`：a 较大（a 胜）
    /// - `.orderedSame`：时间、设备、opId 完全相同（调用方按幂等处理）
    public static func compareOps(_ a: SyncChange, _ b: SyncChange, now: Double, maxFutureSkewMs: Double = SyncOrdering.maxFutureSkewMs) -> ComparisonResult {
        let ta = normalizeUpdatedAt(a.updatedAt, now: now, maxFutureSkewMs: maxFutureSkewMs)
        let tb = normalizeUpdatedAt(b.updatedAt, now: now, maxFutureSkewMs: maxFutureSkewMs)
        if ta != tb { return ta < tb ? .orderedAscending : .orderedDescending }
        if a.deviceId != b.deviceId { return a.deviceId < b.deviceId ? .orderedAscending : .orderedDescending }
        if a.opId != b.opId { return a.opId < b.opId ? .orderedAscending : .orderedDescending }
        return .orderedSame
    }

    /// a 是否在该排序下胜过 b（严格大于）。
    public static func isWinner(_ a: SyncChange, over b: SyncChange, now: Double, maxFutureSkewMs: Double = SyncOrdering.maxFutureSkewMs) -> Bool {
        return compareOps(a, b, now: now, maxFutureSkewMs: maxFutureSkewMs) == .orderedDescending
    }

    /// 升序排列（排序键较小在前，最后一个为胜者）。
    public static func sortedAscending(_ ops: [SyncChange], now: Double, maxFutureSkewMs: Double = SyncOrdering.maxFutureSkewMs) -> [SyncChange] {
        return ops.enumerated()
            .sorted { lhs, rhs in
                let result = compareOps(lhs.element, rhs.element, now: now, maxFutureSkewMs: maxFutureSkewMs)
                if result == .orderedSame { return lhs.offset < rhs.offset }
                return result == .orderedAscending
            }
            .map { $0.element }
    }
}
