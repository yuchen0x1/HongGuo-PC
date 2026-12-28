// HongGuo iOS — 播放页（AVPlayer + SwiftUI VideoPlayer 封装）
// - 播放地址来自 GET /api/series/:id/play（仅内存使用，不写日志/不落盘/不进错误文案）。
// - AVPlayerItem 状态用 KVO（status / isPlaybackLikelyToKeepUp）观察；播放结束用 AVPlayerItemDidPlayToEndTime 通知。
// - 切集使用 PlaybackRules.pickNextEpisode（按 vidIndex，尊重“自动下一集”）；
//   续播起点使用 PlaybackRules.resumePosition；每 5 秒与暂停时写入 sample 进度，播完写入 completed；
//   “从头播放”写入 intent=reset、resetGeneration+1 的进度。
// - 音频会话设为 playback，用于后台音频（Info.plist 仅声明 UIBackgroundModes=audio）；PiP 未声明、未实现。
// - 不支持的线路类型（非 hls/mp4、非 http/https）或 AVPlayerItem 失败时给出明确中文提示，不暴露原始错误 URL。
// 状态：源码脚手架，未编译、未在真机验证真实分集播放/后台音频/切集。

import SwiftUI
import AVKit
import AVFoundation
import Combine

// MARK: - 播放状态

enum PlaybackStatus: Equatable {
    case idle
    case loading
    case ready
    case ended
    case unsupported(String)
    case failed(String)
}

// MARK: - ViewModel

final class PlayerViewModel: NSObject, ObservableObject {
    let player = AVPlayer()

    @Published private(set) var status: PlaybackStatus = .idle
    @Published private(set) var episodes: [Episode] = []
    @Published private(set) var currentVid: String = ""
    @Published private(set) var currentTitle: String = ""
    @Published private(set) var nextEpisodeTitle: String?
    @Published private(set) var isPlaying: Bool = false
    @Published private(set) var isBuffering: Bool = false
    @Published private(set) var positionSec: Double = 0
    @Published private(set) var totalDurationSec: Double = 0
    @Published private(set) var backgroundAudioWarning: String?

    private var repository: (any ContentRepository)?
    private weak var library: LibraryStore?
    private var seriesId: String = ""
    private var seriesTitle: String = ""
    private var started = false

    private var statusObservation: NSKeyValueObservation?
    private var bufferObservation: NSKeyValueObservation?
    private var endObserver: NSObjectProtocol?
    private var timeObserver: Any?
    private var loadTask: Task<Void, Never>?
    private var wasPlaying = false
    private var didReachEnd = false

    // MARK: 生命周期

    /// 进入播放页时调用一次。
    func start(repository: any ContentRepository, library: LibraryStore, seriesId: String, initialVid: String, seriesTitle: String, episodes: [Episode]) {
        guard !started else { return }
        started = true
        self.repository = repository
        self.library = library
        self.seriesId = seriesId
        self.seriesTitle = seriesTitle
        self.episodes = PlaybackRules.orderedByVidIndex(episodes)
        self.currentVid = initialVid
        installTimeObserver()
        configureAudioSession()
        updateTitles()
        if self.episodes.isEmpty {
            loadEpisodesThenPlay()
        } else {
            loadCurrentItem()
        }
    }

    /// 离开播放页时调用：保存进度、移除观察者、释放播放器与音频会话。
    func teardown() {
        loadTask?.cancel()
        loadTask = nil
        if status == .ready && !didReachEnd {
            saveSampleProgress()
        }
        player.pause()
        detachItem()
        if let timeObserver {
            player.removeTimeObserver(timeObserver)
            self.timeObserver = nil
        }
        player.replaceCurrentItem(with: nil)
        isPlaying = false
        isBuffering = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    deinit {
        if let timeObserver { player.removeTimeObserver(timeObserver) }
        if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
        statusObservation?.invalidate()
        bufferObservation?.invalidate()
    }

    // MARK: 对 UI 的控制

    var hasPreviousEpisode: Bool {
        return PlaybackRules.pickPreviousEpisode(episodes, currentVid: currentVid) != nil
    }

    var hasNextEpisode: Bool {
        return PlaybackRules.pickNextEpisode(episodes, currentVid: currentVid, autoNext: true) != nil
    }

    func togglePlayPause() {
        guard status == .ready else { return }
        if player.timeControlStatus == .playing {
            player.pause()
        } else if didReachEnd {
            replayFromStart()
        } else {
            player.play()
        }
    }

    func playNext() {
        if let next = PlaybackRules.pickNextEpisode(episodes, currentVid: currentVid, autoNext: true) {
            switchTo(vid: next.vid)
        }
    }

    func playPrevious() {
        if let previous = PlaybackRules.pickPreviousEpisode(episodes, currentVid: currentVid) {
            switchTo(vid: previous.vid)
        }
    }

    /// 从头播放当前集：写入新 resetGeneration 的 reset 进度，再从 0 秒开始。
    func replayFromStart() {
        guard let library else { return }
        let existing = library.progress(seriesId: seriesId, vid: currentVid)
        let now = (Date().timeIntervalSince1970 * 1000).rounded()
        let reset = PlaybackRules.resetProgress(
            existing: existing,
            seriesId: seriesId,
            vid: currentVid,
            vidIndex: currentVidIndex,
            now: now,
            updatedBy: library.localActorId,
            durationSec: totalDurationSec
        )
        library.saveProgress(reset)
        didReachEnd = false
        positionSec = 0
        if let item = player.currentItem, status == .ready || status == .ended {
            item.seek(to: .zero, toleranceBefore: .zero, toleranceAfter: .zero)
            status = .ready
            player.play()
            updateTitles()
        } else {
            loadCurrentItem()
        }
    }

    func retry() {
        if episodes.isEmpty {
            loadEpisodesThenPlay()
        } else {
            loadCurrentItem()
        }
    }

    /// 切换分集：先保存当前集采样进度，再加载新一集。
    func switchTo(vid: String, saveCurrent: Bool = true) {
        if saveCurrent && status == .ready && !didReachEnd {
            saveSampleProgress()
        }
        currentVid = vid
        positionSec = 0
        totalDurationSec = 0
        loadCurrentItem()
    }

    // MARK: 加载流程

    private func configureAudioSession() {
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .moviePlayback, options: [])
            try session.setActive(true)
        } catch {
            // 后台音频会话配置失败不阻断前台播放；只提示“后台音频未启用”。
            backgroundAudioWarning = "后台音频会话未启用"
        }
    }

    /// 未传入分集列表时（例如从资料库“最近观看”直接进入），先加载剧集详情。
    private func loadEpisodesThenPlay() {
        guard let repository else { return }
        let requestedSeriesId = seriesId
        loadTask?.cancel()
        status = .loading
        loadTask = Task { @MainActor [weak self] in
            do {
                let detail = try await repository.series(seriesId: requestedSeriesId)
                guard let self, !Task.isCancelled else { return }
                self.episodes = PlaybackRules.orderedByVidIndex(detail.episodes)
                if self.currentVid.isEmpty, let first = self.episodes.first {
                    self.currentVid = first.vid
                }
                self.updateTitles()
                self.loadCurrentItem()
            } catch is CancellationError {
                // 已取消：不改状态
            } catch let error as RepositoryError {
                guard let self, !Task.isCancelled, error != .cancelled else { return }
                self.status = .failed(error.userMessage)
            } catch {
                guard let self, !Task.isCancelled else { return }
                self.status = .failed("加载剧集失败，请稍后重试")
            }
        }
    }

    private func loadCurrentItem() {
        guard let repository else { return }
        loadTask?.cancel()
        detachItem()
        let requestedSeriesId = seriesId
        let vid = currentVid
        let quality = library?.settings.playback.defaultQuality ?? "auto"
        status = .loading
        isBuffering = false
        didReachEnd = false
        loadTask = Task { @MainActor [weak self] in
            do {
                let payload = try await repository.play(seriesId: requestedSeriesId, vid: vid, quality: quality)
                guard let self, !Task.isCancelled, self.currentVid == vid else { return }
                guard let source = Self.selectSource(payload.sources) else {
                    self.status = .unsupported("当前线路没有 iOS 可播放的格式（需要 HLS 或 MP4 线路），或地址不是 http/https。")
                    return
                }
                self.attach(source: source)
            } catch is CancellationError {
                // 已取消：不改状态
            } catch let error as RepositoryError {
                guard let self, !Task.isCancelled, self.currentVid == vid, error != .cancelled else { return }
                self.status = .failed(error.userMessage)
            } catch {
                guard let self, !Task.isCancelled, self.currentVid == vid else { return }
                self.status = .failed("获取播放地址失败，请稍后重试")
            }
        }
    }

    /// 只选择 AVPlayer 可预期的线路：HLS 优先，其次 MP4，且必须是 http/https。
    /// 其它类型（other、ByteVC2 等未验证编码）不猜测支持 → 返回 nil，由 UI 明确提示。
    static func selectSource(_ sources: [PlaySource]) -> PlaySource? {
        let playable = sources.filter { source in
            let type = source.type.lowercased()
            guard type == "hls" || type == "mp4" else { return false }
            guard let url = URL(string: source.url), let scheme = url.scheme?.lowercased() else { return false }
            guard scheme == "https" || scheme == "http", let host = url.host, !host.isEmpty else { return false }
            return true
        }
        if let hls = playable.first(where: { $0.type.lowercased() == "hls" }) { return hls }
        return playable.first(where: { $0.type.lowercased() == "mp4" })
    }

    private func attach(source: PlaySource) {
        guard let url = URL(string: source.url) else {
            status = .unsupported("播放地址无效。")
            return
        }
        detachItem()
        let item = AVPlayerItem(url: url)
        // AVPlayerItem.status 的 KVO 回调可能在非主线程触发，统一切回主线程更新 @Published 状态。
        statusObservation = item.observe(\.status, options: [.new]) { [weak self] observedItem, _ in
            let itemStatus = observedItem.status
            let durationSec = observedItem.duration.seconds
            DispatchQueue.main.async {
                self?.handleItemStatus(itemStatus, durationSec: durationSec)
            }
        }
        bufferObservation = item.observe(\.isPlaybackLikelyToKeepUp, options: [.new]) { [weak self] observedItem, _ in
            let likelyToKeepUp = observedItem.isPlaybackLikelyToKeepUp
            DispatchQueue.main.async {
                self?.handleBufferChange(likelyToKeepUp)
            }
        }
        endObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
            self?.handlePlaybackEnded()
        }
        player.replaceCurrentItem(with: item)
        updateTitles()
    }

    private func detachItem() {
        statusObservation?.invalidate()
        statusObservation = nil
        bufferObservation?.invalidate()
        bufferObservation = nil
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
            self.endObserver = nil
        }
    }

    // MARK: 播放器回调

    private func handleItemStatus(_ itemStatus: AVPlayerItem.Status, durationSec: Double) {
        switch itemStatus {
        case .readyToPlay:
            let knownDuration = (durationSec.isFinite && durationSec > 0) ? durationSec : 0
            totalDurationSec = knownDuration
            let resume = PlaybackRules.resumePosition(
                progress: library?.progress(seriesId: seriesId, vid: currentVid),
                durationSec: knownDuration > 0 ? knownDuration : nil
            )
            if resume > 0 {
                let target = CMTime(seconds: resume, preferredTimescale: 600)
                player.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero)
                positionSec = resume
            } else {
                positionSec = 0
            }
            player.play()
            status = .ready
            updateTitles()
        case .failed:
            // 不把 AVPlayerItem.error / errorLog 的原始描述（可能包含 URL）暴露到界面或日志。
            player.replaceCurrentItem(with: nil)
            status = .failed("视频无法播放：格式可能不受当前设备支持，或线路暂时不可用。")
        case .unknown:
            status = .loading
        @unknown default:
            status = .failed("视频无法播放：未知的播放器状态。")
        }
    }

    private func handleBufferChange(_ likelyToKeepUp: Bool) {
        isBuffering = (status == .ready) && !likelyToKeepUp
    }

    private func handlePlaybackEnded() {
        guard status == .ready else { return }
        didReachEnd = true
        isPlaying = false
        wasPlaying = false
        saveProgress(completed: true, intent: .explicit, position: totalDurationSec, duration: totalDurationSec)
        let autoNext = library?.settings.playback.autoNext ?? true
        if let next = PlaybackRules.pickNextEpisode(episodes, currentVid: currentVid, autoNext: autoNext) {
            switchTo(vid: next.vid, saveCurrent: false)
        } else {
            status = .ended
            updateTitles()
        }
    }

    private func installTimeObserver() {
        guard timeObserver == nil else { return }
        let interval = CMTime(seconds: 5, preferredTimescale: 600)
        timeObserver = player.addPeriodicTimeObserver(forInterval: interval, queue: .main) { [weak self] time in
            self?.handleTick(time)
        }
    }

    /// 每 5 秒触发：更新位置；播放中写 sample 进度；检测到“播放 → 暂停”（包括系统原生控制条暂停）时也保存一次。
    private func handleTick(_ time: CMTime) {
        guard status == .ready else { return }
        let seconds = time.seconds
        if seconds.isFinite, seconds >= 0 {
            positionSec = seconds
        }
        let playingNow = player.timeControlStatus == .playing
        if playingNow {
            isPlaying = true
            saveProgress(completed: false, intent: .sample, position: positionSec, duration: totalDurationSec)
        } else if wasPlaying {
            isPlaying = false
            if !didReachEnd {
                saveProgress(completed: false, intent: .sample, position: positionSec, duration: totalDurationSec)
            }
        } else {
            isPlaying = false
        }
        wasPlaying = playingNow
    }

    // MARK: 进度保存

    private var currentVidIndex: Int {
        return episodes.first(where: { $0.vid == currentVid })?.vidIndex ?? 0
    }

    private func saveSampleProgress() {
        guard !didReachEnd else { return }
        saveProgress(completed: false, intent: .sample, position: positionSec, duration: totalDurationSec)
    }

    private func saveProgress(completed: Bool, intent: PlaybackIntent, position: Double, duration: Double) {
        guard let library else { return }
        let existing = library.progress(seriesId: seriesId, vid: currentVid)
        let safePosition = (position.isFinite && position > 0) ? position : 0
        let safeDuration = (duration.isFinite && duration > 0) ? duration : (existing?.durationSec ?? 0)
        let record = PlaybackProgress(
            seriesId: seriesId,
            vid: currentVid,
            vidIndex: currentVidIndex,
            positionSec: completed ? max(safePosition, safeDuration) : safePosition,
            durationSec: safeDuration,
            completed: completed,
            intent: intent,
            resetGeneration: existing?.resetGeneration ?? 0,
            updatedAt: (Date().timeIntervalSince1970 * 1000).rounded(),
            updatedBy: library.localActorId
        )
        library.saveProgress(record)
    }

    // MARK: 标题

    private func updateTitles() {
        if let current = episodes.first(where: { $0.vid == currentVid }) {
            let indexPart = current.vidIndex > 0 ? "第 \(current.vidIndex) 集" : ""
            let parts = [seriesTitle, indexPart, current.title].filter { !$0.isEmpty }
            currentTitle = parts.isEmpty ? "播放" : parts.joined(separator: " · ")
        } else {
            currentTitle = seriesTitle.isEmpty ? "播放" : seriesTitle
        }
        let next = PlaybackRules.pickNextEpisode(episodes, currentVid: currentVid, autoNext: true)
        if let next {
            nextEpisodeTitle = next.vidIndex > 0 ? "第 \(next.vidIndex) 集" : (next.title.isEmpty ? "下一集" : next.title)
        } else {
            nextEpisodeTitle = nil
        }
    }
}

// MARK: - 播放页视图

struct PlayerView: View {
    let seriesId: String
    let initialVid: String
    let seriesTitle: String
    let episodes: [Episode]

    @EnvironmentObject private var library: LibraryStore
    @Environment(\.contentRepository) private var repository
    @StateObject private var model = PlayerViewModel()

    init(seriesId: String, initialVid: String, seriesTitle: String, episodes: [Episode] = []) {
        self.seriesId = seriesId
        self.initialVid = initialVid
        self.seriesTitle = seriesTitle
        self.episodes = episodes
    }

    var body: some View {
        ZStack {
            Theme.stage.ignoresSafeArea()
            VideoPlayer(player: model.player)
                .ignoresSafeArea(edges: .bottom)
            overlay
        }
        .navigationTitle(model.currentTitle.isEmpty ? seriesTitle : model.currentTitle)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarColorScheme(.dark, for: .navigationBar)
        .toolbarBackground(Theme.stage, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
        .task {
            model.start(
                repository: repository,
                library: library,
                seriesId: seriesId,
                initialVid: initialVid,
                seriesTitle: seriesTitle,
                episodes: episodes
            )
        }
        .onDisappear {
            model.teardown()
        }
    }

    @ViewBuilder
    private var overlay: some View {
        switch model.status {
        case .idle, .loading:
            VStack(spacing: Theme.spaceM) {
                ProgressView()
                    .tint(.white)
                Text("正在准备播放…")
                    .font(.subheadline)
                    .foregroundStyle(.white.opacity(0.85))
            }
            .padding(Theme.spaceXL)
            .background(Color.black.opacity(0.55), in: RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
        case .unsupported(let message):
            PlayerNoticeCard(systemImage: "exclamationmark.triangle.fill", title: "不支持的播放格式", message: message, retry: nil)
        case .failed(let message):
            PlayerNoticeCard(systemImage: "xmark.octagon.fill", title: "无法播放", message: message, retry: { model.retry() })
        case .ready, .ended:
            VStack {
                Spacer()
                bottomBar
            }
        }
    }

    private var bottomBar: some View {
        VStack(alignment: .leading, spacing: Theme.spaceS) {
            if model.status == .ended {
                Text("已播放完毕")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white)
            }
            if let warning = model.backgroundAudioWarning {
                Text(warning)
                    .font(.caption)
                    .foregroundStyle(.orange)
            }
            HStack(spacing: Theme.spaceM) {
                Button {
                    model.togglePlayPause()
                } label: {
                    Label(model.isPlaying ? "暂停" : "播放", systemImage: model.isPlaying ? "pause.fill" : "play.fill")
                }
                .buttonStyle(.borderedProminent)
                .tint(Theme.accent)

                Button {
                    model.replayFromStart()
                } label: {
                    Label("从头播放", systemImage: "gobackward")
                }
                .buttonStyle(.bordered)

                Button {
                    model.playPrevious()
                } label: {
                    Label("上一集", systemImage: "backward.end.fill")
                }
                .buttonStyle(.bordered)
                .disabled(!model.hasPreviousEpisode)

                Button {
                    model.playNext()
                } label: {
                    Label(model.nextEpisodeTitle.map { "下一集 · \($0)" } ?? "下一集", systemImage: "forward.end.fill")
                }
                .buttonStyle(.bordered)
                .disabled(!model.hasNextEpisode)
            }
            .font(.subheadline)
            .tint(.white)

            if model.isBuffering && model.isPlaying {
                Label("缓冲中…", systemImage: "hourglass")
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.8))
            }
        }
        .padding(Theme.spaceM)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            LinearGradient(
                colors: [Color.black.opacity(0.0), Color.black.opacity(0.78)],
                startPoint: .top,
                endPoint: .bottom
            )
        )
    }
}

private struct PlayerNoticeCard: View {
    let systemImage: String
    let title: String
    let message: String
    var retry: (() -> Void)?

    var body: some View {
        VStack(spacing: Theme.spaceM) {
            Image(systemName: systemImage)
                .font(.system(size: 34, weight: .regular))
                .foregroundStyle(Theme.accent)
                .accessibilityHidden(true)
            Text(title)
                .font(.headline)
                .foregroundStyle(.white)
            Text(message)
                .font(.subheadline)
                .foregroundStyle(.white.opacity(0.85))
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            if let retry {
                Button("重试", action: retry)
                    .buttonStyle(.borderedProminent)
                    .tint(Theme.accent)
            }
        }
        .padding(Theme.spaceXL)
        .frame(maxWidth: 360)
        .background(Color.black.opacity(0.78), in: RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
        .padding(Theme.spaceL)
    }
}
