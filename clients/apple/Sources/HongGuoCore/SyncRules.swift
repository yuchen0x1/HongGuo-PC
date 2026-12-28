// HongGuoCore — 同步关键不变量纯规则镜像（仅 Foundation）
// 事实来源：src/core/sync/protocol.mjs、src/core/sync/conflict.mjs、server/sync/index.mjs、
//           conformance/sync/*.json 与 .local/analysis/wave1/CONTRACTS.md §4。
// 用途：让原生端在离线/本地预检时与共享契约保持一致（排序、resetGeneration、墓碑 GC、
//       快照防复活、下载敏感字段剥离）。本文件不替代服务端裁决；完整原生同步引擎尚未接入。

import Foundation

public enum SyncRules {
    public static let protocolVersion: String = "1.0"
    /// 与 JS MAX_FUTURE_SKEW_MS 一致（5 分钟）。
    public static let maxFutureSkewMs: Double = 5 * 60_000
    /// 墓碑保留期：180 天（server/sync/index.mjs tombstoneRetentionMs 默认值）。
    public static let tombstoneRetentionMs: Double = 180 * 24 * 3600 * 1000

    /// 与 JS SYNC_ENTITIES 顺序一致。
    public static let entities: [String] = SyncEntity.allCases.map { $0.rawValue }

    /// 与 JS SYNCABLE_SETTING_KEYS 一致（顺序即契约顺序）。
    public static let syncableSettingKeys: [String] = [
        "locale",
        "theme",
        "playback.autoNext",
        "playback.defaultQuality",
        "playback.volume",
        "downloads.quality",
        "notifications.enabled",
    ]

    /// 与 JS DEVICE_LOCAL_SETTING_KEYS 一致（直接进入同步载荷必须忽略）。
    public static let deviceLocalSettingKeys: [String] = [
        "proxy",
        "downloadDirectory",
        "windowBounds",
        "closeToTray",
        "gpuSafeMode",
        "zoomFactor",
        "trayEnabled",
        "deviceLocal",
    ]

    /// 与 JS DOWNLOAD_ALLOWED_FIELDS 一致（下载同步元数据白名单）。
    public static let downloadAllowedFields: [String] = [
        "seriesId",
        "episodeVid",
        "vidIndex",
        "title",
        "quality",
        "status",
        "progress",
        "errorCode",
        "completedByDeviceId",
        "createdAt",
    ]

    /// 与 JS DOWNLOAD_FORBIDDEN_FIELDS 一致（即使出现在载荷中也必须剥离）。
    public static let downloadForbiddenFields: [String] = [
        "destination",
        "path",
        "url",
        "headers",
        "bytesLocal",
        "localPath",
        "filePath",
        "savePath",
        "directory",
        "uri",
        "signedUrl",
        "sourceUrl",
        "playlistUrl",
        "segmentUrls",
        "cookie",
        "token",
        "authorization",
        "bytes",
    ]

    /// 设备确认状态（对齐 server/sync/index.mjs state.devices 的 revoked / ackCursor）。
    public struct DeviceAckStatus: Equatable, Sendable {
        public var deviceId: String
        public var revoked: Bool
        public var ackCursor: Int

        public init(deviceId: String, revoked: Bool, ackCursor: Int) {
            self.deviceId = deviceId
            self.revoked = revoked
            self.ackCursor = ackCursor
        }
    }

    /// 墓碑回收双条件（对齐 server/sync/index.mjs reclaimTombstones）：
    /// 1) 服务端确认删除起已满 180 天；2) 所有未撤销设备 ackCursor >= 墓碑 dataVersion。
    /// 注意：activeWindowMs 在服务端不参与回收判定（见 server/sync/index.mjs:244）。
    public static func canReclaimTombstone(
        deletedAt: Double,
        now: Double,
        tombstoneDataVersion: Int,
        devices: [DeviceAckStatus],
        retentionMs: Double = SyncRules.tombstoneRetentionMs
    ) -> Bool {
        guard deletedAt.isFinite, now.isFinite, now - deletedAt >= retentionMs else { return false }
        let unrevoked = devices.filter { !$0.revoked }
        return unrevoked.allSatisfy { $0.ackCursor >= tombstoneDataVersion }
    }

    /// 快照缺实体且 baseVersion > 0 → 必须丢弃（STALE_BASE，防删除前离线修改复活）。
    public static func shouldDiscardOnSnapshotMissing(baseVersion: Int) -> Bool {
        return baseVersion > 0
    }

    /// 收藏/续播指针墓碑恢复条件：只有已观察删除（baseVersion >= 删除时 dataVersion）可恢复。
    public static func canRestoreAfterTombstone(baseVersion: Int, tombstoneDataVersion: Int) -> Bool {
        return baseVersion >= tombstoneDataVersion
    }

    /// 剥离下载同步载荷的本机/敏感字段（对齐 src/core/sync/conflict.mjs stripDownloadFields）。
    public static func stripDownloadFields(_ fields: [String: JSONValue]) -> (fields: [String: JSONValue], stripped: [String]) {
        var out: [String: JSONValue] = [:]
        var stripped: [String] = []
        for key in fields.keys.sorted() {
            guard downloadAllowedFields.contains(key), let value = fields[key] else {
                stripped.append(key)
                continue
            }
            var sanitized: JSONValue? = nil
            switch key {
            case "seriesId", "episodeVid", "status", "errorCode", "completedByDeviceId":
                if let text = value.stringValue { sanitized = .string(jsSlice(text, 160)) }
            case "title":
                if let text = value.stringValue { sanitized = .string(jsSlice(text, 256)) }
            case "quality":
                if let text = value.stringValue { sanitized = .string(jsSlice(text, 32)) }
            case "vidIndex":
                if let number = value.doubleValue, number.isFinite, number >= 0, number == number.rounded() {
                    sanitized = .number(number)
                }
            case "progress", "createdAt":
                if let number = value.doubleValue, number.isFinite {
                    sanitized = .number(number)
                }
            default:
                sanitized = nil
            }
            if let sanitized {
                out[key] = sanitized
            } else {
                stripped.append(key)
            }
        }
        return (out, stripped)
    }

    /// 意图优先级（对齐 conflict.mjs INTENT_TIER：reset=3, seek/explicit=2, sample=1）。
    public static func intentTier(_ intent: PlaybackIntent) -> Int {
        switch intent {
        case .reset: return 3
        case .seek, .explicit: return 2
        case .sample: return 1
        }
    }

    /// 冲突合并中的服务端记录（对齐 conformance/sync/playback-progress.json 的 current 形状）。
    public struct ProgressRecord: Equatable, Sendable {
        public var fields: PlaybackProgress
        public var dataVersion: Int
        public var updatedAt: Double
        public var deviceId: String
        public var lastOpId: String

        public init(fields: PlaybackProgress, dataVersion: Int, updatedAt: Double, deviceId: String, lastOpId: String) {
            self.fields = fields
            self.dataVersion = dataVersion
            self.updatedAt = updatedAt
            self.deviceId = deviceId
            self.lastOpId = lastOpId
        }
    }

    /// 进度冲突裁决结果（status / reason 与 JS resolveChange 的固定契约字符串一致）。
    public struct ProgressDecision: Equatable, Sendable {
        public var status: String
        public var reason: String
        public var record: PlaybackProgress?

        public init(status: String, reason: String, record: PlaybackProgress?) {
            self.status = status
            self.reason = reason
            self.record = record
        }
    }

    /// 纯函数镜像 resolveProgressChange（playbackProgress 的代际 / 意图 / 总排序裁决）；
    /// 不修改入参，ignored 时 record 为 nil。对齐 conformance/sync/playback-progress.json。
    public static func resolveProgress(current: ProgressRecord?, incoming: SyncChange, baseVersion: Int, now: Double) -> ProgressDecision {
        let ignore = { (reason: String) -> ProgressDecision in ProgressDecision(status: "ignored", reason: reason, record: nil) }
        if incoming.tombstone {
            return ignore("TOMBSTONE_NOT_SUPPORTED")
        }
        let parsed = EntityIds.parse(incoming.entityId)
        let vid = (parsed?.entity == .playbackProgress && !(parsed?.vid ?? "").isEmpty)
            ? (parsed?.vid ?? "")
            : (incoming.fields["vid"]?.stringValue ?? "")
        let rawIntent = incoming.fields["intent"]?.stringValue?.lowercased() ?? "sample"
        let intent = PlaybackIntent(rawValue: rawIntent) ?? .sample
        let rawGen = incoming.fields["resetGeneration"]?.doubleValue
        let resetGeneration = (rawGen != nil && rawGen!.isFinite && rawGen! >= 0 && rawGen! == rawGen!.rounded())
            ? Int(rawGen!) : 0
        var fields = PlaybackProgress(
            seriesId: parsed?.seriesId ?? "",
            vid: vid,
            vidIndex: intField(incoming.fields["vidIndex"], max: 10_000_000),
            positionSec: nonNegField(incoming.fields["positionSec"]),
            durationSec: nonNegField(incoming.fields["durationSec"]),
            completed: incoming.fields["completed"]?.boolValue == true,
            intent: intent,
            resetGeneration: resetGeneration
        )
        if intent == .reset {
            fields.positionSec = 0
            fields.completed = false
        }
        let apply = { (reason: String) -> ProgressDecision in
            ProgressDecision(status: "applied", reason: reason, record: fields)
        }
        guard let current else { return apply("CREATED") }

        let curGen = current.fields.resetGeneration
        if resetGeneration < curGen { return ignore("STALE_GENERATION") }
        if resetGeneration > curGen {
            return intent == .reset ? apply("NEW_GENERATION") : ignore("GENERATION_NOT_ALLOWED")
        }
        // 同代际
        if baseVersion == current.dataVersion { return apply("CAUSAL") }
        let incomingTier = intentTier(intent)
        let currentTier = intentTier(current.fields.intent)
        if incomingTier < currentTier { return ignore("INTENT_PRIORITY") }
        if incomingTier > currentTier { return apply("WON_INTENT") }
        if intent == .sample {
            if fields.completed && !current.fields.completed { return apply("WON_COMPLETED") }
            if !fields.completed && current.fields.completed { return ignore("COMPLETED_PRIORITY") }
        }
        let currentOp = SyncChange(
            opId: current.lastOpId,
            entity: .playbackProgress,
            entityId: EntityIds.progressEntityId(seriesId: current.fields.seriesId, vid: current.fields.vid),
            updatedAt: current.updatedAt,
            deviceId: current.deviceId
        )
        return SyncOrdering.compareOps(incoming, currentOp, now: now) == .orderedDescending
            ? apply("WON_ORDER")
            : ignore("STALE_OPERATION")
    }

    // MARK: 私有归一化辅助

    private static func nonNegField(_ value: JSONValue?) -> Double {
        guard let number = value?.doubleValue, number.isFinite, number > 0 else { return 0 }
        return number
    }

    private static func intField(_ value: JSONValue?, max upper: Int) -> Int {
        guard let number = value?.doubleValue, number.isFinite, number >= 0, number <= Double(upper) else { return 0 }
        return Int(number.rounded(.towardZero))
    }

    /// 按 UTF-16 码元截断（对齐 JS String.prototype.slice(0, maxUnits)）。
    private static func jsSlice(_ text: String, _ maxUnits: Int) -> String {
        if text.utf16.count <= maxUnits { return text }
        return String(decoding: Array(text.utf16.prefix(maxUnits)), as: UTF16.self)
    }
}
