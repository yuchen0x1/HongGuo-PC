// HongGuo tvOS — 电视端播放页（AVPlayer + SwiftUI VideoPlayer）
// - 进入后按 route.seriesId 加载剧集列表（GET /api/series/:id），再取播放地址（GET /api/series/:id/play）。
// - 遥控器：VideoPlayer 原生 tvOS 控制层负责播放/暂停与快进快退拖动；页面底部另提供可聚焦按钮
//   （播放/暂停、快退 15 秒、快进 15 秒、上一集、下一集）与“选集”横向列表，全部通过 @FocusState 可聚焦。
// - 切集使用 PlaybackRules.pickNextEpisode / pickPreviousEpisode；播完按“自动下一集”偏好续播（tvOS 暂不持久化偏好，默认开启）。
// - 只接受 HLS / MP4 且为 http/https 的线路；其它类型或 AVPlayerItem 失败给出明确中文提示，不暴露原始 URL。
// - tvOS 端本地资料/进度持久化与 HongGuo Sync 尚未接入（无障碍/审核/地区可用性待评估）。
// 状态：源码脚手架，未编译、未在 Apple TV 实机/模拟器验证。

import SwiftUI
import AVKit
import AVFoundation
import Combine

enum TVPlaybackPhase: Equatable {
    case loading
    case ready
    case unsupported(String)
    case failed(String)
}

final class TVPlayerModel: NSObject, ObservableObject {
    let player = AVPlayer()

    @Published private(set) var phase: TVPlaybackPhase = .loading
    @Published private(set) var episodes: [Episode] = []
    @Published private(set) var currentVid: String = ""
    @Published private(set) var currentTitle: String = ""
    @Published private(set) var isPlaying: Bool = false
    @Published private(set) var positionSec: Double = 0
    @Published private(set) var durationSec: Double = 0

    private var repository: (any ContentRepository)?
    private var seriesId: String = ""
    private var seriesTitle: String = ""
    private var started = false

    private var statusObservation: NSKeyValueObservation?
    private var endObserver: NSObjectProtocol?
    private var timeObserver: Any?
    private var loadTask: Task<Void, Never>?
    private var didReachEnd = false

    // MARK: 生命周期

    func start(repository: any ContentRepository, route: TVRoute) {
        guard !started else { return }
        started = true
        self.repository = repository
        self.seriesId = route.seriesId
        self.seriesTitle = route.title
        self.currentVid = route.initialVid
        configureAudioSession()
        installTimeObserver()
        loadEpisodesThenPlay()
    }

    func teardown() {
        loadTask?.cancel()
        loadTask = nil
        player.pause()
        detachItem()
        if let timeObserver {
            player.removeTimeObserver(timeObserver)
            self.timeObserver = nil
        }
        player.replaceCurrentItem(with: nil)
        isPlaying = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    deinit {
        if let timeObserver { player.removeTimeObserver(timeObserver) }
        if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
        statusObservation?.invalidate()
    }

    // MARK: 控制（遥控器 / 可聚焦按钮）

    var hasPreviousEpisode: Bool {
        return PlaybackRules.pickPreviousEpisode(episodes, currentVid: currentVid) != nil
    }

    var hasNextEpisode: Bool {
        return PlaybackRules.pickNextEpisode(episodes, currentVid: currentVid, autoNext: true) != nil
    }

    func togglePlayPause() {
        guard phase == .ready else { return }
        if player.timeControlStatus == .playing {
            player.pause()
        } else if didReachEnd {
            player.seek(to: .zero)
            didReachEnd = false
            player.play()
        } else {
            player.play()
        }
    }

    func seek(by deltaSeconds: Double) {
        guard phase == .ready, deltaSeconds.isFinite else { return }
        let current = player.currentTime().seconds
        guard current.isFinite else { return }
        let upper = durationSec > 0 ? durationSec : current + deltaSeconds
        let target = max(0, min(upper, current + deltaSeconds))
        player.seek(to: CMTime(seconds: target, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
        positionSec = target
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

    func switchTo(vid: String) {
        currentVid = vid
        positionSec = 0
        durationSec = 0
        loadCurrentItem()
    }

    func retry() {
        if episodes.isEmpty {
            loadEpisodesThenPlay()
        } else {
            loadCurrentItem()
        }
    }

    // MARK: 加载

    private func configureAudioSession() {
        // tvOS 同样配置 playback 会话；后台/熄屏行为与审核要求需单独验证。
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback, options: [])
        try? AVAudioSession.sharedInstance().setActive(true)
    }

    private func loadEpisodesThenPlay() {
        guard let repository else { return }
        let requestedSeriesId = seriesId
        loadTask?.cancel()
        phase = .loading
        loadTask = Task { @MainActor [weak self] in
            do {
                let detail = try await repository.series(seriesId: requestedSeriesId)
                guard let self, !Task.isCancelled else { return }
                self.episodes = PlaybackRules.orderedByVidIndex(detail.episodes)
                guard let first = self.episodes.first else {
                    self.phase = .unsupported("该剧暂时没有可播放的分集。")
                    return
                }
                if self.currentVid.isEmpty || !self.episodes.contains(where: { $0.vid == self.currentVid }) {
                    self.currentVid = first.vid
                }
                self.loadCurrentItem()
            } catch is CancellationError {
                // 已取消
            } catch let error as RepositoryError {
                guard let self, !Task.isCancelled, error != .cancelled else { return }
                self.phase = .failed(error.userMessage)
            } catch {
                guard let self, !Task.isCancelled else { return }
                self.phase = .failed("加载剧集失败，请稍后重试")
            }
        }
    }

    private func loadCurrentItem() {
        guard let repository else { return }
        loadTask?.cancel()
        detachItem()
        let requestedSeriesId = seriesId
        let vid = currentVid
        phase = .loading
        didReachEnd = false
        loadTask = Task { @MainActor [weak self] in
            do {
                let payload = try await repository.play(seriesId: requestedSeriesId, vid: vid, quality: "auto")
                guard let self, !Task.isCancelled, self.currentVid == vid else { return }
                guard let source = Self.selectSource(payload.sources), let url = URL(string: source.url) else {
                    self.phase = .unsupported("当前线路没有 tvOS 可播放的格式（需要 HLS 或 MP4 线路），或地址不是 http/https。")
                    return
                }
                self.attach(url: url)
            } catch is CancellationError {
                // 已取消
            } catch let error as RepositoryError {
                guard let self, !Task.isCancelled, self.currentVid == vid, error != .cancelled else { return }
                self.phase = .failed(error.userMessage)
            } catch {
                guard let self, !Task.isCancelled, self.currentVid == vid else { return }
                self.phase = .failed("获取播放地址失败，请稍后重试")
            }
        }
    }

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

    private func attach(url: URL) {
        detachItem()
        let item = AVPlayerItem(url: url)
        statusObservation = item.observe(\.status, options: [.new]) { [weak self] observedItem, _ in
            let itemStatus = observedItem.status
            let seconds = observedItem.duration.seconds
            DispatchQueue.main.async {
                self?.handleItemStatus(itemStatus, durationSec: seconds)
            }
        }
        endObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
            self?.handlePlaybackEnded()
        }
        player.replaceCurrentItem(with: item)
        updateTitle()
    }

    private func detachItem() {
        statusObservation?.invalidate()
        statusObservation = nil
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
            self.endObserver = nil
        }
    }

    // MARK: 回调

    private func handleItemStatus(_ itemStatus: AVPlayerItem.Status, durationSec: Double) {
        switch itemStatus {
        case .readyToPlay:
            self.durationSec = (durationSec.isFinite && durationSec > 0) ? durationSec : 0
            positionSec = 0
            player.play()
            phase = .ready
            updateTitle()
        case .failed:
            // 不暴露 AVPlayerItem.error / errorLog 的原始描述（可能含签名 URL）。
            player.replaceCurrentItem(with: nil)
            phase = .failed("视频无法播放：格式可能不受当前设备支持，或线路暂时不可用。")
        case .unknown:
            phase = .loading
        @unknown default:
            phase = .failed("视频无法播放：未知的播放器状态。")
        }
    }

    private func handlePlaybackEnded() {
        guard phase == .ready else { return }
        didReachEnd = true
        isPlaying = false
        // 播完自动下一集（tvOS 暂未接入设置同步，默认视为开启自动连播）。
        if let next = PlaybackRules.pickNextEpisode(episodes, currentVid: currentVid, autoNext: true) {
            switchTo(vid: next.vid)
        }
    }

    private func installTimeObserver() {
        guard timeObserver == nil else { return }
        let interval = CMTime(seconds: 1, preferredTimescale: 600)
        timeObserver = player.addPeriodicTimeObserver(forInterval: interval, queue: .main) { [weak self] time in
            guard let self else { return }
            let seconds = time.seconds
            if seconds.isFinite, seconds >= 0 {
                self.positionSec = seconds
            }
            self.isPlaying = self.player.timeControlStatus == .playing
        }
    }

    private func updateTitle() {
        if let current = episodes.first(where: { $0.vid == currentVid }) {
            let indexPart = current.vidIndex > 0 ? "第 \(current.vidIndex) 集" : ""
            let parts = [seriesTitle, indexPart, current.title].filter { !$0.isEmpty }
            currentTitle = parts.isEmpty ? "播放" : parts.joined(separator: " · ")
        } else {
            currentTitle = seriesTitle.isEmpty ? "播放" : seriesTitle
        }
    }
}

// MARK: - 播放页视图

struct TVPlayerView: View {
    let route: TVRoute

    @Environment(\.contentRepository) private var repository
    @StateObject private var model = TVPlayerModel()
    @FocusState private var focusedEpisodeVid: String?

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            VideoPlayer(player: model.player)
                .ignoresSafeArea()
            overlay
        }
        .task {
            model.start(repository: repository, route: route)
        }
        .onDisappear {
            model.teardown()
        }
        // 遥控器播放/暂停键（VideoPlayer 原生控制层同时可用）。
        .onPlayPauseCommand {
            model.togglePlayPause()
        }
    }

    @ViewBuilder
    private var overlay: some View {
        switch model.phase {
        case .loading:
            VStack(spacing: 20) {
                ProgressView()
                Text("正在准备播放…")
                    .font(.system(size: 26))
                    .foregroundStyle(.white.opacity(0.85))
            }
            .padding(48)
            .background(Color.black.opacity(0.55), in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        case .unsupported(let message):
            notice(title: "不支持的播放格式", message: message, showRetry: false)
        case .failed(let message):
            notice(title: "无法播放", message: message, showRetry: true)
        case .ready:
            VStack(spacing: 0) {
                Spacer()
                bottomControls
            }
        }
    }

    private func notice(title: String, message: String, showRetry: Bool) -> some View {
        VStack(spacing: 24) {
            Text(title)
                .font(.system(size: 36, weight: .bold))
                .foregroundStyle(.white)
            Text(message)
                .font(.system(size: 26))
                .foregroundStyle(.white.opacity(0.85))
                .multilineTextAlignment(.center)
                .frame(maxWidth: 900)
            if showRetry {
                Button("重试") { model.retry() }
                    .buttonStyle(TVControlButtonStyle())
            }
        }
        .padding(56)
        .background(Color.black.opacity(0.78), in: RoundedRectangle(cornerRadius: 28, style: .continuous))
        .padding(60)
    }

    private var bottomControls: some View {
        VStack(alignment: .leading, spacing: 20) {
            if !model.currentTitle.isEmpty {
                Text(model.currentTitle)
                    .font(.system(size: 28, weight: .semibold))
                    .foregroundStyle(.white)
            }

            HStack(spacing: 20) {
                Button {
                    model.togglePlayPause()
                } label: {
                    Label(model.isPlaying ? "暂停" : "播放", systemImage: model.isPlaying ? "pause.fill" : "play.fill")
                }
                .buttonStyle(TVControlButtonStyle())

                Button {
                    model.seek(by: -15)
                } label: {
                    Label("快退 15 秒", systemImage: "gobackward.15")
                }
                .buttonStyle(TVControlButtonStyle())

                Button {
                    model.seek(by: 15)
                } label: {
                    Label("快进 15 秒", systemImage: "goforward.15")
                }
                .buttonStyle(TVControlButtonStyle())

                Button {
                    model.playPrevious()
                } label: {
                    Label("上一集", systemImage: "backward.end.fill")
                }
                .buttonStyle(TVControlButtonStyle())
                .disabled(!model.hasPreviousEpisode)

                Button {
                    model.playNext()
                } label: {
                    Label("下一集", systemImage: "forward.end.fill")
                }
                .buttonStyle(TVControlButtonStyle())
                .disabled(!model.hasNextEpisode)
            }

            if !model.episodes.isEmpty {
                episodeStrip
            }
        }
        .padding(.horizontal, 80)
        .padding(.bottom, 56)
        .padding(.top, 24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            LinearGradient(
                colors: [Color.black.opacity(0.0), Color.black.opacity(0.82)],
                startPoint: .top,
                endPoint: .bottom
            )
        )
    }

    /// 选集：横向可聚焦列表；焦点记忆由 @FocusState 记录当前聚焦分集。
    private var episodeStrip: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("选集（\(model.episodes.count)）")
                .font(.system(size: 24, weight: .semibold))
                .foregroundStyle(.white.opacity(0.85))
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 16) {
                    ForEach(model.episodes) { episode in
                        Button {
                            model.switchTo(vid: episode.vid)
                        } label: {
                            Text("第 \(episode.vidIndex) 集")
                        }
                        .buttonStyle(TVEpisodeChipStyle(isCurrent: episode.vid == model.currentVid))
                        .focused($focusedEpisodeVid, equals: episode.vid)
                    }
                }
                .padding(.vertical, 10)
            }
        }
    }
}

// MARK: - 焦点样式（tvOS）

struct TVControlButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        TVControlButtonBody(configuration: configuration)
    }
}

private struct TVControlButtonBody: View {
    let configuration: ButtonStyleConfiguration
    @Environment(\.isFocused) private var isFocused

    var body: some View {
        configuration.label
            .font(.system(size: 26, weight: .semibold))
            .padding(.horizontal, 26)
            .padding(.vertical, 14)
            .background(isFocused ? Color.white : Color.white.opacity(0.16), in: Capsule())
            .foregroundStyle(isFocused ? Color.black : Color.white)
            .scaleEffect(isFocused ? 1.06 : 1.0)
            .animation(.easeOut(duration: 0.15), value: isFocused)
    }
}

struct TVEpisodeChipStyle: ButtonStyle {
    let isCurrent: Bool

    func makeBody(configuration: Configuration) -> some View {
        TVEpisodeChipBody(configuration: configuration, isCurrent: isCurrent)
    }
}

private struct TVEpisodeChipBody: View {
    let configuration: ButtonStyleConfiguration
    let isCurrent: Bool
    @Environment(\.isFocused) private var isFocused

    var body: some View {
        configuration.label
            .font(.system(size: 24, weight: .medium))
            .padding(.horizontal, 22)
            .padding(.vertical, 12)
            .background(background, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .foregroundStyle(isFocused ? Color.black : Color.white)
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(isFocused ? Color.white : (isCurrent ? TVTheme.accent : Color.clear), lineWidth: 4)
            )
            .scaleEffect(isFocused ? 1.06 : 1.0)
            .animation(.easeOut(duration: 0.15), value: isFocused)
    }

    private var background: Color {
        if isFocused { return .white }
        if isCurrent { return TVTheme.accent.opacity(0.55) }
        return Color.white.opacity(0.16)
    }
}
