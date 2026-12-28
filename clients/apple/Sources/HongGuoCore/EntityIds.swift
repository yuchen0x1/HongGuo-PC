// HongGuoCore — 同步实体 ID 构造
// 与 src/core/models.mjs / CONTRACTS §4 的格式保持一致：
//   episodeKey / progressEntityId : series:<sid>:episode:<vid>
//   resumePointerEntityId         : series:<sid>:resume
//   libraryEntityId               : library:<sid>
//   watchEntityId                 : watch:<sid>:<vid>
//   settings                      : settings:user
//   device                        : device:<deviceId>
//   download                      : download:<ownerDeviceId>:<taskId>
// 所有 ID 均为字符串；原生移植尚未经 conformance/ 夹具验证。

import Foundation

public enum EntityIds {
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
}
