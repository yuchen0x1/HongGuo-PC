// HongGuoCore — 同步时间归一化与操作总排序
// 对齐 CONTRACTS §4、src/core/sync/protocol.mjs R4/R5/R6 与 conformance/sync/protocol.json：
//   normalizeUpdatedAt(updatedAt, { now, maxFutureSkewMs = 5 * 60_000 })：
//     无效（非有限/<=0）→ 0；大于 now + skew → now；否则原值。
//   总排序 (normalizedUpdatedAt 升序, deviceId 升序, opId 升序)，较大者胜；
//   字符串按 UTF-16 码元字典序比较（不是 Swift String 的规范等价排序，也不是 localeCompare）。
//
// 范围声明：本文件只提供“可确定的总排序原语与变更信封校验”。
// 完整的冲突合并（收藏/追剧逐字段合并、watch 代际并集、playback resetGeneration 覆盖与意图优先级、
// 设置逐字段合并、墓碑因果判定、续播指针）在 SyncRules.swift 中提供纯规则镜像；
// 服务端事实来源仍是 src/core/sync 与 conformance/ 夹具，原生端不得用本文件替代服务端判定。

import Foundation

public enum SyncOrdering {
    /// 允许的未来时钟偏差：5 分钟（与 JS MAX_FUTURE_SKEW_MS 一致）。
    public static let maxFutureSkewMs: Double = 5 * 60_000

    /// 按 UTF-16 码元字典序比较（对齐 JS 的 `<` 字符串比较；Swift String `<` 使用规范等价排序，不等价）。
    public static func compareUTF16(_ a: String, _ b: String) -> ComparisonResult {
        var lhs = a.utf16.makeIterator()
        var rhs = b.utf16.makeIterator()
        while true {
            switch (lhs.next(), rhs.next()) {
            case (nil, nil):
                return .orderedSame
            case (nil, _):
                return .orderedAscending
            case (_, nil):
                return .orderedDescending
            case let (lu?, ru?):
                if lu != ru { return lu < ru ? .orderedAscending : .orderedDescending }
            }
        }
    }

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
        let deviceOrder = compareUTF16(a.deviceId, b.deviceId)
        if deviceOrder != .orderedSame { return deviceOrder }
        return compareUTF16(a.opId, b.opId)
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

    /// 客户端变更信封校验，返回对齐 JS validateChange 的错误码数组（空数组表示合法）。
    /// 客户端推送不得携带 dataVersion：dataVersion 仅由服务端分配（DATA_VERSION_NOT_ALLOWED）。
    public static func validateClientPayload(_ change: SyncChange) -> [String] {
        var errors: [String] = []
        let version = change.protocolVersion.trimmingCharacters(in: .whitespacesAndNewlines)
        if version.isEmpty || version.utf16.count > 32 {
            errors.append("PROTOCOL_VERSION_INVALID")
        }
        let opId = change.opId.trimmingCharacters(in: .whitespacesAndNewlines)
        if opId.isEmpty || change.opId.utf16.count > 200 {
            errors.append("OP_ID_INVALID")
        }
        let entity = SyncEntity(rawValue: change.entity)
        if entity == nil {
            errors.append("ENTITY_INVALID")
        }
        let parsed = EntityIds.parse(change.entityId)
        if parsed == nil {
            errors.append("ENTITY_ID_INVALID")
        } else if let entity, parsed?.entity != entity {
            errors.append("ENTITY_ID_MISMATCH")
        }
        if change.baseVersion < 0 {
            errors.append("BASE_VERSION_INVALID")
        }
        if !change.updatedAt.isFinite {
            errors.append("UPDATED_AT_INVALID")
        }
        if change.deviceId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            errors.append("DEVICE_ID_INVALID")
        }
        if change.dataVersion != nil {
            errors.append("DATA_VERSION_NOT_ALLOWED")
        }
        return errors
    }
}
