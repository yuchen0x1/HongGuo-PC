// HongGuo iOS — 剧集详情（剧集列表 + 已看/进度 + 收藏/追剧）
// 数据：GET /api/series/:id → ok({ series, episodes })。
// 状态：源码脚手架，未编译、未连接真实服务端验证。

import SwiftUI

struct SeriesDetailView: View {
    let series: Series

    @EnvironmentObject private var library: LibraryStore
    @Environment(\.contentRepository) private var repository
    @State private var phase: LoadPhase = .idle
    @State private var detail: SeriesDetailPayload?
    @State private var loadError: String = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.spaceL) {
                header
                actionRow
                episodesSection
            }
            .padding(.vertical, Theme.spaceL)
        }
        .background(Theme.canvas.ignoresSafeArea())
        .navigationTitle(hgDisplayTitle(displaySeries.title))
        .navigationBarTitleDisplayMode(.inline)
        .task {
            library.rememberSeries(displaySeries)
            if phase == .idle {
                await load()
            }
        }
    }

    /// 详情加载成功前先用列表页传入的 Series 渲染头部。
    private var displaySeries: Series {
        return detail?.series ?? series
    }

    private var orderedEpisodes: [Episode] {
        return PlaybackRules.orderedByVidIndex(detail?.episodes ?? [])
    }

    // MARK: 头部

    private var header: some View {
        HStack(alignment: .top, spacing: Theme.spaceM) {
            ZStack {
                RoundedRectangle(cornerRadius: Theme.posterRadius, style: .continuous).fill(Theme.sidebar)
                if let url = hgSafeRemoteURL(displaySeries.coverUrl) {
                    AsyncImage(url: url) { phase in
                        switch phase {
                        case .success(let image): image.resizable().scaledToFill()
                        case .failure: Image(systemName: "photo").font(.title).foregroundStyle(Theme.textMuted)
                        case .empty: ProgressView()
                        @unknown default: EmptyView()
                        }
                    }
                } else {
                    Image(systemName: "photo").font(.title).foregroundStyle(Theme.textMuted)
                }
            }
            .frame(width: 104, height: 139)
            .clipShape(RoundedRectangle(cornerRadius: Theme.posterRadius, style: .continuous))

            VStack(alignment: .leading, spacing: Theme.spaceXS) {
                Text(hgDisplayTitle(displaySeries.title))
                    .font(.title2.weight(.bold))
                    .foregroundStyle(Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                if displaySeries.totalEpisodes > 0 {
                    Text("共 \(displaySeries.totalEpisodes) 集")
                        .font(.subheadline)
                        .foregroundStyle(Theme.textSecondary)
                }
                if !displaySeries.summary.isEmpty {
                    Text(displaySeries.summary)
                        .font(.footnote)
                        .foregroundStyle(Theme.textSecondary)
                        .lineLimit(5)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, Theme.spaceL)
    }

    // MARK: 操作按钮

    private var actionRow: some View {
        VStack(alignment: .leading, spacing: Theme.spaceM) {
            HStack(spacing: Theme.spaceM) {
                Button {
                    _ = library.toggleFavorite(displaySeries)
                } label: {
                    Label(library.isFavorite(displaySeries.seriesId) ? "已收藏" : "收藏",
                          systemImage: library.isFavorite(displaySeries.seriesId) ? "heart.fill" : "heart")
                        .frame(minWidth: 88, minHeight: 44)
                }
                .buttonStyle(.bordered)
                .tint(library.isFavorite(displaySeries.seriesId) ? Theme.accent : Theme.textSecondary)

                Button {
                    _ = library.toggleFollowed(displaySeries)
                } label: {
                    Label(library.isFollowed(displaySeries.seriesId) ? "已追剧" : "追剧",
                          systemImage: library.isFollowed(displaySeries.seriesId) ? "bookmark.fill" : "bookmark")
                        .frame(minWidth: 88, minHeight: 44)
                }
                .buttonStyle(.bordered)
                .tint(library.isFollowed(displaySeries.seriesId) ? Theme.accent : Theme.textSecondary)
            }

            if let resume = resumeTarget {
                NavigationLink {
                    PlayerView(
                        seriesId: displaySeries.seriesId,
                        initialVid: resume.episode.vid,
                        seriesTitle: hgDisplayTitle(displaySeries.title),
                        episodes: orderedEpisodes
                    )
                } label: {
                    Label(resumeLabel(resume), systemImage: "play.fill")
                        .font(.body.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 48)
                }
                .buttonStyle(.borderedProminent)
                .tint(Theme.accent)
            }
        }
        .padding(.horizontal, Theme.spaceL)
    }

    private struct ResumeTarget {
        let episode: Episode
        let progress: PlaybackProgress
    }

    /// 续播目标：未完成且有进度的最近一条进度对应的分集。
    private var resumeTarget: ResumeTarget? {
        let episodes = orderedEpisodes
        guard !episodes.isEmpty else { return nil }
        let candidates = library.progressList(seriesId: displaySeries.seriesId)
            .filter { !$0.completed && $0.positionSec > 0 }
            .sorted { $0.updatedAt > $1.updatedAt }
        for progress in candidates {
            if let episode = episodes.first(where: { $0.vid == progress.vid }) {
                return ResumeTarget(episode: episode, progress: progress)
            }
        }
        return nil
    }

    private func resumeLabel(_ target: ResumeTarget) -> String {
        let position = PlaybackRules.resumePosition(progress: target.progress, durationSec: target.episode.durationSec > 0 ? target.episode.durationSec : nil)
        let index = target.episode.vidIndex > 0 ? target.episode.vidIndex : 0
        if position > 0 {
            return "继续播放 第 \(index) 集 · \(hgFormatDuration(position))"
        }
        return "播放 第 \(index) 集"
    }

    // MARK: 剧集列表

    @ViewBuilder
    private var episodesSection: some View {
        switch phase {
        case .idle, .loading:
            StateMessageView(systemImage: "list.number", title: "正在加载剧集…", message: nil)
                .frame(minHeight: 200)
        case .failed(let message):
            StateMessageView(
                systemImage: "exclamationmark.triangle",
                title: "剧集加载失败",
                message: message,
                retryTitle: "重试",
                onRetry: { Task { await load() } }
            )
            .frame(minHeight: 220)
        case .loaded:
            if orderedEpisodes.isEmpty {
                StateMessageView(
                    systemImage: "list.number",
                    title: "暂无可播放的分集",
                    message: "服务端没有返回该剧的分集列表。"
                )
                .frame(minHeight: 200)
            } else {
                VStack(alignment: .leading, spacing: Theme.spaceS) {
                    Text("选集（\(orderedEpisodes.count)）")
                        .font(.title3.weight(.semibold))
                        .foregroundStyle(Theme.textPrimary)
                        .padding(.horizontal, Theme.spaceL)

                    LazyVStack(spacing: 0) {
                        ForEach(orderedEpisodes) { episode in
                            NavigationLink {
                                PlayerView(
                                    seriesId: displaySeries.seriesId,
                                    initialVid: episode.vid,
                                    seriesTitle: hgDisplayTitle(displaySeries.title),
                                    episodes: orderedEpisodes
                                )
                            } label: {
                                EpisodeRow(
                                    episode: episode,
                                    progress: library.progress(seriesId: displaySeries.seriesId, vid: episode.vid)
                                )
                            }
                            .buttonStyle(.plain)
                            Divider().overlay(Theme.border).padding(.leading, 64)
                        }
                    }
                    .background(Theme.surface)
                }
            }
        }
    }

    // MARK: 加载

    @MainActor
    private func load() async {
        phase = .loading
        do {
            let payload = try await repository.series(seriesId: series.seriesId)
            detail = payload
            library.rememberSeries(payload.series)
            phase = .loaded
        } catch let error as RepositoryError {
            loadError = error.userMessage
            phase = .failed(error.userMessage)
        } catch is CancellationError {
            // 视图离开：不改状态
        } catch {
            loadError = "加载失败，请稍后重试"
            phase = .failed(loadError)
        }
    }
}

// MARK: - 分集行

private struct EpisodeRow: View {
    let episode: Episode
    let progress: PlaybackProgress?

    var body: some View {
        HStack(spacing: Theme.spaceM) {
            ZStack {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(statusColor.opacity(0.14))
                Text("\(episode.vidIndex)")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(statusColor)
            }
            .frame(width: 40, height: 40)

            VStack(alignment: .leading, spacing: 2) {
                Text(episode.title.isEmpty ? "第 \(episode.vidIndex) 集" : episode.title)
                    .font(.body.weight(.medium))
                    .foregroundStyle(Theme.textPrimary)
                    .lineLimit(1)
                HStack(spacing: Theme.spaceS) {
                    Text(statusText)
                        .font(.caption)
                        .foregroundStyle(statusColor)
                    if episode.durationSec > 0 {
                        Text(hgFormatDuration(episode.durationSec))
                            .font(.caption)
                            .foregroundStyle(Theme.textMuted)
                    }
                }
            }
            Spacer(minLength: 0)
            Image(systemName: "play.circle")
                .font(.title3)
                .foregroundStyle(Theme.accent)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, Theme.spaceL)
        .padding(.vertical, Theme.spaceM)
        .frame(minHeight: 56)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(episode.title.isEmpty ? "第 \(episode.vidIndex) 集" : episode.title)，\(statusText)")
    }

    private var isCompleted: Bool {
        return progress?.completed == true
    }

    private var isInProgress: Bool {
        guard let progress, !progress.completed, progress.positionSec > 0 else { return false }
        return true
    }

    private var statusColor: Color {
        if isCompleted { return Theme.success }
        if isInProgress { return Theme.accent }
        return Theme.textMuted
    }

    private var statusText: String {
        if let progress, progress.completed { return "已看" }
        if let progress, progress.positionSec > 0 {
            if progress.durationSec > 0 {
                let ratio = max(0, min(1, progress.positionSec / progress.durationSec))
                return "看到 \(Int((ratio * 100).rounded()))%"
            }
            return "看到 \(hgFormatDuration(progress.positionSec))"
        }
        return "未看"
    }
}
