// HongGuo iOS — 资料库（收藏 / 追剧 / 管理 / 最近观看）
// 数据全部来自本机 LibraryStore（Application Support 下的 JSON，原子写，损坏回退）；不访问网络。
// 状态：源码脚手架，未编译、未运行。

import SwiftUI

enum LibraryFilter: String, CaseIterable, Identifiable {
    case favorite
    case followed
    case managed

    var id: String { rawValue }

    var title: String {
        switch self {
        case .favorite: return "收藏"
        case .followed: return "追剧"
        case .managed: return "管理"
        }
    }

    var emptyTitle: String {
        switch self {
        case .favorite: return "还没有收藏的剧集"
        case .followed: return "还没有追剧"
        case .managed: return "还没有加入管理的剧集"
        }
    }

    var emptyMessage: String {
        switch self {
        case .favorite: return "在剧集详情页点击“收藏”，之后可在这里快速找到。"
        case .followed: return "在剧集详情页点击“追剧”，更新会集中显示在这里。"
        case .managed: return "在剧集详情页点击“管理”，把正在看的剧加入资料库管理。"
        }
    }
}

struct LibraryView: View {
    @EnvironmentObject private var library: LibraryStore
    @State private var filter: LibraryFilter = .favorite

    private let columns = [GridItem(.adaptive(minimum: 132), spacing: Theme.spaceM, alignment: .top)]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.spaceL) {
                if let notice = library.recoveryNotice {
                    noticeBanner(notice)
                }

                Picker("资料库分类", selection: $filter) {
                    ForEach(LibraryFilter.allCases) { item in
                        Text(item.title).tag(item)
                    }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, Theme.spaceL)

                filteredSection

                recentSection
            }
            .padding(.vertical, Theme.spaceL)
        }
        .background(Theme.canvas.ignoresSafeArea())
        .navigationTitle("资料库")
    }

    // MARK: 提示条

    private func noticeBanner(_ text: String) -> some View {
        HStack(alignment: .top, spacing: Theme.spaceS) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(Theme.danger)
                .accessibilityHidden(true)
            Text(text)
                .font(.footnote)
                .foregroundStyle(Theme.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(Theme.spaceM)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Theme.danger.opacity(0.4), lineWidth: 1)
        )
        .padding(.horizontal, Theme.spaceL)
    }

    // MARK: 分类内容

    @ViewBuilder
    private var filteredSection: some View {
        let items = itemsForFilter()
        if items.isEmpty {
            StateMessageView(
                systemImage: "books.vertical",
                title: filter.emptyTitle,
                message: filter.emptyMessage
            )
            .frame(minHeight: 240)
        } else {
            LazyVGrid(columns: columns, alignment: .leading, spacing: Theme.spaceL) {
                ForEach(items) { item in
                    NavigationLink {
                        SeriesDetailView(series: hgSeries(from: item))
                    } label: {
                        PosterCard(series: hgSeries(from: item), width: 132)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, Theme.spaceL)
        }
    }

    private func itemsForFilter() -> [LibraryItem] {
        switch filter {
        case .favorite: return library.favoriteItems()
        case .followed: return library.followedItems()
        case .managed: return library.managedItems()
        }
    }

    // MARK: 最近观看

    @ViewBuilder
    private var recentSection: some View {
        let recent = library.recentlyWatched(limit: 12)
        if !recent.isEmpty {
            VStack(alignment: .leading, spacing: Theme.spaceS) {
                Text("最近观看")
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(Theme.textPrimary)
                    .padding(.horizontal, Theme.spaceL)

                LazyVStack(spacing: 0) {
                    ForEach(recent) { progress in
                        NavigationLink {
                            PlayerView(
                                seriesId: progress.seriesId,
                                initialVid: progress.vid,
                                seriesTitle: titleForSeries(progress.seriesId),
                                episodes: []
                            )
                        } label: {
                            RecentWatchRow(progress: progress)
                        }
                        .buttonStyle(.plain)
                        Divider().overlay(Theme.border).padding(.leading, Theme.spaceL)
                    }
                }
                .background(Theme.surface)
            }
        }
    }

    private func titleForSeries(_ seriesId: String) -> String {
        if let title = library.item(for: seriesId)?.title, !title.isEmpty { return title }
        return "剧集"
    }
}

private struct RecentWatchRow: View {
    let progress: PlaybackProgress

    var body: some View {
        HStack(spacing: Theme.spaceM) {
            Image(systemName: progress.completed ? "checkmark.circle.fill" : "play.circle.fill")
                .font(.title2)
                .foregroundStyle(progress.completed ? Theme.success : Theme.accent)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text("第 \(progress.vidIndex) 集")
                    .font(.body.weight(.medium))
                    .foregroundStyle(Theme.textPrimary)
                Text(statusText)
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.textMuted)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, Theme.spaceL)
        .padding(.vertical, Theme.spaceM)
        .frame(minHeight: 56)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var statusText: String {
        if progress.completed { return "已看完" }
        if progress.durationSec > 0 {
            let ratio = max(0, min(1, progress.positionSec / progress.durationSec))
            return "已看 \(Int((ratio * 100).rounded()))%"
        }
        if progress.positionSec > 0 {
            return "看到 \(hgFormatDuration(progress.positionSec))"
        }
        return "尚未开始"
    }
}
