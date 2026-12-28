// HongGuo iOS — 本地资料库（收藏/追剧/管理、播放进度、共享设置）
// - 仅保存非敏感本地数据：Application Support/HongGuo/library.json，JSON 原子写（临时文件 + 替换）。
// - 文件损坏或无法解析：把原文件改名为 library.corrupt-<时间戳>.json 保留现场，回退为空资料库。
// - 绝不保存任何凭据（同步令牌、官方账号 Cookie/会话、代理密码）；这些只能进 KeychainStore。
// - 同步（HongGuo Sync）尚未接入：这里写出的实体字段是给 P10 同步层预留的本地形态，不宣称已同步。
// 状态：源码脚手架，未编译、未运行。

import Foundation
import Combine

// MARK: - 持久化形态

struct PersistedLibraryState: Codable {
    static let currentSchemaVersion = 1

    var schemaVersion: Int
    var localActorId: String
    var items: [LibraryItem]
    var progress: [PlaybackProgress]
    var settings: UserSettings

    static var empty: PersistedLibraryState {
        return PersistedLibraryState(
            schemaVersion: currentSchemaVersion,
            localActorId: "",
            items: [],
            progress: [],
            settings: SettingsRules.defaultSettings
        )
    }

    /// 读取后的容错归一化：丢弃无主键记录、修正非法设置值。旧 schema 迁移按 P10 数据迁移设计另做。
    func sanitized() -> PersistedLibraryState {
        var next = self
        next.schemaVersion = Self.currentSchemaVersion
        next.items = items.filter { !$0.seriesId.isEmpty }
        next.progress = progress.compactMap { raw in
            guard !raw.seriesId.isEmpty, !raw.vid.isEmpty else { return nil }
            var fixed = raw
            fixed.resetGeneration = max(0, raw.resetGeneration)
            if !fixed.positionSec.isFinite { fixed.positionSec = 0 }
            if !fixed.durationSec.isFinite { fixed.durationSec = 0 }
            return fixed
        }
        next.settings = SettingsRules.normalize(settings)
        return next
    }
}

// MARK: - LibraryStore

final class LibraryStore: ObservableObject {
    /// 所有条目（含墓碑），键为 seriesId。
    @Published private(set) var items: [String: LibraryItem] = [:]
    /// 播放进度，键为 progressEntityId（series:<sid>:episode:<vid>）。
    @Published private(set) var progressByEntityId: [String: PlaybackProgress] = [:]
    /// 共享设置（可同步白名单字段）；设备本地字段不在此处。
    @Published private(set) var settings: UserSettings = SettingsRules.defaultSettings
    /// 非 nil 时表示发生了损坏回退或存储不可用，UI 可提示用户。
    @Published private(set) var recoveryNotice: String?

    /// 本地操作者标识：仅写入 progress.updatedBy 方便本地排障。
    /// 注意：它不是 HongGuo Sync 的安装级 deviceId；同步设备 ID 首次注册后必须存 KeychainStore。
    let localActorId: String

    private let fileURL: URL
    private let fileManager: FileManager
    private var persistenceAvailable: Bool

    init(fileManager: FileManager = .default) {
        self.fileManager = fileManager
        let base = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? fileManager.temporaryDirectory
        let directory = base.appendingPathComponent("HongGuo", isDirectory: true)
        let url = directory.appendingPathComponent("library.json", isDirectory: false)
        self.fileURL = url

        var loaded = PersistedLibraryState.empty
        var notice: String? = nil
        var available = true

        do {
            try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
            if fileManager.fileExists(atPath: url.path) {
                let data = try Data(contentsOf: url)
                do {
                    let decoded = try JSONDecoder().decode(PersistedLibraryState.self, from: data)
                    loaded = decoded.sanitized()
                } catch {
                    // 损坏回退：保留现场另存，不覆盖原文件，不崩溃。
                    let stamp = Int(Date().timeIntervalSince1970)
                    let backup = directory.appendingPathComponent("library.corrupt-\(stamp).json")
                    try? fileManager.moveItem(at: url, to: backup)
                    notice = "本地资料文件已损坏，已回退为空资料库并保留备份"
                }
            }
        } catch {
            available = false
            notice = "本地资料存储暂不可用，本次运行的改动不会持久化"
        }

        self.persistenceAvailable = available
        self.items = Dictionary(uniqueKeysWithValues: loaded.items.map { ($0.seriesId, $0) })
        self.progressByEntityId = Dictionary(uniqueKeysWithValues: loaded.progress.map { ($0.id, $0) })
        self.settings = loaded.settings
        self.localActorId = loaded.localActorId.isEmpty ? UUID().uuidString : loaded.localActorId
        self.recoveryNotice = notice

        if loaded.localActorId.isEmpty && available {
            persist()
        }
    }

    // MARK: 收藏 / 追剧 / 管理

    func item(for seriesId: String) -> LibraryItem? {
        return items[seriesId]
    }

    func isFavorite(_ seriesId: String) -> Bool {
        return items[seriesId]?.favorite == true && items[seriesId]?.tombstone != true
    }

    func isFollowed(_ seriesId: String) -> Bool {
        return items[seriesId]?.followed == true && items[seriesId]?.tombstone != true
    }

    func isManaged(_ seriesId: String) -> Bool {
        return items[seriesId]?.managed == true && items[seriesId]?.tombstone != true
    }

    /// 活跃条目（非墓碑），按 updatedAt 倒序。
    func activeItems() -> [LibraryItem] {
        return items.values
            .filter { $0.isActive }
            .sorted { $0.updatedAt > $1.updatedAt }
    }

    func favoriteItems() -> [LibraryItem] {
        return activeItems().filter { $0.favorite }
    }

    func followedItems() -> [LibraryItem] {
        return activeItems().filter { $0.followed }
    }

    func managedItems() -> [LibraryItem] {
        return activeItems().filter { $0.managed }
    }

    @discardableResult
    func toggleFavorite(_ series: Series) -> Bool {
        let next = !isFavorite(series.seriesId)
        _ = mutateLibraryItem(for: series, bump: true) { $0.favorite = next }
        return next
    }

    @discardableResult
    func toggleFollowed(_ series: Series) -> Bool {
        let next = !isFollowed(series.seriesId)
        _ = mutateLibraryItem(for: series, bump: true) { $0.followed = next }
        return next
    }

    @discardableResult
    func setManaged(_ series: Series, value: Bool) -> LibraryItem {
        return mutateLibraryItem(for: series, bump: true) { $0.managed = value }
    }

    /// 记录剧集元信息（标题/封面）并确保条目存在；不改变收藏/追剧标记，不无条件刷新 updatedAt。
    func rememberSeries(_ series: Series) {
        guard !series.seriesId.isEmpty else { return }
        if let existing = items[series.seriesId] {
            let titleChanged = !series.title.isEmpty && existing.title != series.title
            let coverChanged = !series.coverUrl.isEmpty && existing.coverUrl != series.coverUrl
            guard titleChanged || coverChanged else { return }
            var next = existing
            if titleChanged { next.title = series.title }
            if coverChanged { next.coverUrl = series.coverUrl }
            next.updatedAt = Self.nowMillis()
            items[series.seriesId] = next
            persist()
        } else {
            var created = LibraryItem(seriesId: series.seriesId)
            created.title = series.title
            created.coverUrl = series.coverUrl
            items[series.seriesId] = created
            persist()
        }
    }

    /// 从资料库移除：写墓碑（tombstone = true），保留记录供同步删除传播；UI 不再展示。
    func tombstone(seriesId: String) {
        guard var existing = items[seriesId], !existing.tombstone else { return }
        existing.tombstone = true
        existing.favorite = false
        existing.followed = false
        existing.managed = false
        existing.updatedAt = Self.nowMillis()
        items[seriesId] = existing
        persist()
    }

    @discardableResult
    private func mutateLibraryItem(for series: Series, bump: Bool, transform: (inout LibraryItem) -> Void) -> LibraryItem {
        var item = items[series.seriesId] ?? LibraryItem(seriesId: series.seriesId)
        if item.seriesId.isEmpty { item.seriesId = series.seriesId }
        if item.title.isEmpty { item.title = series.title }
        if item.coverUrl.isEmpty { item.coverUrl = series.coverUrl }
        if item.tombstone {
            // 墓碑后的重新收藏按“重新添加”处理：清墓碑并写入新版本时间。
            item.tombstone = false
        }
        transform(&item)
        if bump { item.updatedAt = Self.nowMillis() }
        items[series.seriesId] = item
        persist()
        return item
    }

    // MARK: 播放进度

    func progress(seriesId: String, vid: String) -> PlaybackProgress? {
        return progressByEntityId[EntityIds.progressEntityId(seriesId: seriesId, vid: vid)]
    }

    /// 某剧的全部进度，按 vidIndex 升序。
    func progressList(seriesId: String) -> [PlaybackProgress] {
        return progressByEntityId.values
            .filter { $0.seriesId == seriesId }
            .sorted { lhs, rhs in
                if lhs.vidIndex != rhs.vidIndex { return lhs.vidIndex < rhs.vidIndex }
                return lhs.vid < rhs.vid
            }
    }

    /// 最近观看（有进度或已完成），按 updatedAt 倒序。
    func recentlyWatched(limit: Int = 10) -> [PlaybackProgress] {
        return progressByEntityId.values
            .filter { $0.completed || $0.positionSec > 0 }
            .sorted { $0.updatedAt > $1.updatedAt }
            .prefix(max(0, limit))
            .map { $0 }
    }

    /// 保存进度。resetGeneration 不允许为负；同集写入按“整条覆盖本地值”，跨设备合并由 P10 同步规则负责。
    func saveProgress(_ progress: PlaybackProgress) {
        guard !progress.seriesId.isEmpty, !progress.vid.isEmpty else { return }
        var fixed = progress
        fixed.resetGeneration = max(0, progress.resetGeneration)
        if !fixed.positionSec.isFinite || fixed.positionSec < 0 { fixed.positionSec = 0 }
        if !fixed.durationSec.isFinite || fixed.durationSec < 0 { fixed.durationSec = 0 }
        if fixed.updatedBy.isEmpty { fixed.updatedBy = localActorId }
        progressByEntityId[fixed.id] = fixed
        persist()
    }

    // MARK: 设置

    /// 应用设置补丁：只应用白名单内合法字段；返回校验错误（空数组=全部合法）。
    @discardableResult
    func applySettingsPatch(_ patch: SettingsPatch) -> [String] {
        let errors = SettingsRules.validate(patch)
        let next = SettingsRules.applyPatch(current: settings, patch: patch)
        if next != settings {
            settings = next
            persist()
        }
        return errors
    }

    /// 可同步设置投影（P10 同步载荷使用；当前仅本地构造，未发送）。
    func syncableSettings() -> SyncableSettings {
        return SettingsRules.pickSyncable(settings)
    }

    // MARK: 持久化

    func makeState() -> PersistedLibraryState {
        return PersistedLibraryState(
            schemaVersion: PersistedLibraryState.currentSchemaVersion,
            localActorId: localActorId,
            items: items.values.sorted { $0.seriesId < $1.seriesId },
            progress: progressByEntityId.values.sorted { $0.id < $1.id },
            settings: settings
        )
    }

    /// 原子写入（Data.write .atomic：先写临时文件再替换目标）。
    private func persist() {
        guard persistenceAvailable else { return }
        do {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys]
            let data = try encoder.encode(makeState())
            try fileManager.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: fileURL, options: [.atomic])
            if recoveryNotice != nil, recoveryNotice?.hasPrefix("本地资料存储") == true {
                recoveryNotice = nil
            }
        } catch {
            // 写入失败不崩溃：保留内存状态，下次变更再尝试；不降级为明文凭据或其他目录。
            recoveryNotice = "本地资料写入失败，本次运行的改动可能不会持久化"
        }
    }

    static func nowMillis() -> Double {
        return (Date().timeIntervalSince1970 * 1000).rounded()
    }
}
