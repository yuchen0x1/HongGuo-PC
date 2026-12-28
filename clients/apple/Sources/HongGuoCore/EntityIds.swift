// HongGuoCore — 同步实体 ID 构造与解析
// 与 src/core/models.mjs / src/core/sync/protocol.mjs / CONTRACTS §4 的格式保持一致：
//   episodeKey / progressEntityId : series:<sid>:episode:<vid>
//   resumePointerEntityId         : series:<sid>:resume
//   libraryEntityId               : library:<sid>
//   watchEntityId                 : watch:<sid>:<vid>
//   settings                      : settings:user
//   device                        : device:<deviceId>
//   download                      : download:<ownerDeviceId>:<taskId>
// 所有 ID 均为字符串；原生移植尚未经 conformance/ 夹具验证。
// 规则（对齐 src/core/sync/protocol.mjs R6）：每个 ':' 分隔片段为 1-160 个 UTF-16 码元且不含空白/冒号，
// entityId 总长 <= 200；构造器仅负责拼接，发送前应用 isValidIdToken / parse 校验。

import Foundation

public struct ParsedEntityId: Equatable, Sendable {
    public var entity: SyncEntity
    public var seriesId: String?
    public var vid: String?
    public var deviceId: String?
    public var ownerDeviceId: String?
    public var taskId: String?

    public init(
        entity: SyncEntity,
        seriesId: String? = nil,
        vid: String? = nil,
        deviceId: String? = nil,
        ownerDeviceId: String? = nil,
        taskId: String? = nil
    ) {
        self.entity = entity
        self.seriesId = seriesId
        self.vid = vid
        self.deviceId = deviceId
        self.ownerDeviceId = ownerDeviceId
        self.taskId = taskId
    }
}

public enum EntityIds {
    public static let entityIdMaxLength: Int = 200
    public static let idTokenMaxLength: Int = 160

    /// 对齐 JS ID_TOKEN_PATTERN = /^[^\s:]{1,160}$/（长度按 UTF-16 码元计）。
    public static func isValidIdToken(_ token: String) -> Bool {
        let length = token.utf16.count
        guard length >= 1 && length <= idTokenMaxLength else { return false }
        for scalar in token.unicodeScalars {
            if scalar == ":" || CharacterSet.whitespacesAndNewlines.contains(scalar) {
                return false
            }
        }
        return true
    }

    /// 分集键 / 播放进度实体 ID。
    public static func episodeKey(seriesId: String, vid: String) -> String {
        return "series:\(seriesId):episode:\(vid)"
    }

    public static func progressEntityId(seriesId: String, vid: String) -> String {
        return "series:\(seriesId):episode:\(vid)"
    }

    /// 续播指针（独立于进度，不以最大集号推导）。
    public static func resumePointerEntityId(seriesId: String) -> String {
        return "series:\(seriesId):resume"
    }

    public static func libraryEntityId(seriesId: String) -> String {
        return "library:\(seriesId)"
    }

    public static func watchEntityId(seriesId: String, vid: String) -> String {
        return "watch:\(seriesId):\(vid)"
    }

    public static let settingsEntityId: String = "settings:user"

    public static func deviceEntityId(deviceId: String) -> String {
        return "device:\(deviceId)"
    }

    /// 下载元数据键含所有者设备 ID；仅 owner 设备可写。
    public static func downloadEntityId(ownerDeviceId: String, taskId: String) -> String {
        return "download:\(ownerDeviceId):\(taskId)"
    }

    /// 对齐 src/core/sync/protocol.mjs parseEntityId：非法输入返回 nil，不抛错。
    public static func parse(_ entityId: String) -> ParsedEntityId? {
        if entityId.isEmpty || entityId.utf16.count > entityIdMaxLength { return nil }
        let parts = entityId.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        switch parts.first {
        case "library":
            if parts.count == 2 && isValidIdToken(parts[1]) {
                return ParsedEntityId(entity: .library, seriesId: parts[1])
            }
        case "series":
            if parts.count == 4 && parts[2] == "episode" && isValidIdToken(parts[1]) && isValidIdToken(parts[3]) {
                return ParsedEntityId(entity: .playbackProgress, seriesId: parts[1], vid: parts[3])
            }
            if parts.count == 3 && parts[2] == "resume" && isValidIdToken(parts[1]) {
                return ParsedEntityId(entity: .resumePointer, seriesId: parts[1])
            }
        case "watch":
            if parts.count == 3 && isValidIdToken(parts[1]) && isValidIdToken(parts[2]) {
                return ParsedEntityId(entity: .watch, seriesId: parts[1], vid: parts[2])
            }
        case "settings":
            if parts.count == 2 && parts[1] == "user" {
                return ParsedEntityId(entity: .settings)
            }
        case "device":
            if parts.count == 2 && isValidIdToken(parts[1]) {
                return ParsedEntityId(entity: .device, deviceId: parts[1])
            }
        case "download":
            if parts.count == 3 && isValidIdToken(parts[1]) && isValidIdToken(parts[2]) {
                return ParsedEntityId(entity: .download, ownerDeviceId: parts[1], taskId: parts[2])
            }
        default:
            return nil
        }
        return nil
    }

    /// 实体类型与 entityId 是否匹配（对齐 entityIdMatchesEntity）。
    public static func matches(entity: SyncEntity, entityId: String) -> Bool {
        return parse(entityId)?.entity == entity
    }
}
