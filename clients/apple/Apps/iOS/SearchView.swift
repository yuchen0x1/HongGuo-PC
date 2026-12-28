// HongGuo iOS — 搜索
// 数据：GET /api/search?q=<kw>&page=<n> → ok({ items: Series[], page, pageSize, hasMore })。
// 触屏优先：提交式搜索（键盘“搜索”键或按钮），不做逐字符请求；空关键词不请求。
// 状态：源码脚手架，未编译、未连接真实服务端验证。

import SwiftUI

struct SearchView: View {
    @Environment(\.contentRepository) private var repository
    @State private var query: String = ""
    @State private var submittedQuery: String = ""
    @State private var phase: LoadPhase = .idle
    @State private var items: [Series] = []
    @State private var page: Int = 1
    @State private var hasMore: Bool = false
    @State private var loadingMore: Bool = false
    @FocusState private var searchFieldFocused: Bool

    var body: some View {
        VStack(spacing: 0) {
            searchBar
            Divider().overlay(Theme.border)
            content
        }
        .background(Theme.canvas.ignoresSafeArea())
        .navigationTitle("搜索")
        .navigationBarTitleDisplayMode(.inline)
    }

    // MARK: 搜索栏

    private var searchBar: some View {
        HStack(spacing: Theme.spaceS) {
            HStack(spacing: Theme.spaceS) {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(Theme.textMuted)
                    .accessibilityHidden(true)
                TextField("搜索剧名或关键词", text: $query)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled(true)
                    .submitLabel(.search)
                    .focused($searchFieldFocused)
                    .onSubmit { submit() }
                    .accessibilityLabel("搜索关键词")
                if !query.isEmpty {
                    Button {
                        query = ""
                        searchFieldFocused = true
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(Theme.textMuted)
                    }
                    .accessibilityLabel("清空搜索关键词")
                }
            }
            .padding(.horizontal, Theme.spaceM)
            .frame(minHeight: 44)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .stroke(searchFieldFocused ? Theme.accent : Theme.border, lineWidth: 1)
            )

            Button("搜索", action: submit)
                .buttonStyle(.borderedProminent)
                .tint(Theme.accent)
                .frame(minHeight: 44)
                .disabled(query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .padding(.horizontal, Theme.spaceL)
        .padding(.vertical, Theme.spaceM)
        .background(Theme.canvas)
    }

    // MARK: 内容区

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .idle:
            StateMessageView(
                systemImage: "magnifyingglass",
                title: "搜索剧集",
                message: "输入剧名或关键词后点击“搜索”。搜索由服务端 /api 提供，结果以服务端实际返回为准。"
            )
        case .loading:
            StateMessageView(systemImage: "magnifyingglass", title: "正在搜索…", message: nil)
        case .failed(let message):
            StateMessageView(
                systemImage: "exclamationmark.triangle",
                title: "搜索失败",
                message: message,
                retryTitle: "重试",
                onRetry: { Task { await search(query: submittedQuery, page: 1) } }
            )
        case .loaded:
            if items.isEmpty {
                StateMessageView(
                    systemImage: "questionmark.folder",
                    title: "没有找到相关剧集",
                    message: "没有与“\(submittedQuery)”匹配的结果，试试更短的关键词。"
                )
            } else {
                resultList
            }
        }
    }

    private var resultList: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                ForEach(items) { series in
                    NavigationLink {
                        SeriesDetailView(series: series)
                    } label: {
                        SearchResultRow(series: series)
                    }
                    .buttonStyle(.plain)
                    Divider().overlay(Theme.border).padding(.leading, 96)
                }
                if hasMore {
                    Button {
                        Task { await search(query: submittedQuery, page: page + 1) }
                    } label: {
                        if loadingMore {
                            ProgressView()
                        } else {
                            Text("加载更多")
                        }
                    }
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .disabled(loadingMore)
                }
            }
        }
    }

    // MARK: 行为

    private func submit() {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            phase = .idle
            items = []
            return
        }
        searchFieldFocused = false
        Task { await search(query: trimmed, page: 1) }
    }

    @MainActor
    private func search(query: String, page targetPage: Int) async {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }

        if targetPage <= 1 {
            submittedQuery = trimmed
            phase = .loading
            items = []
        } else {
            loadingMore = true
        }

        do {
            let payload = try await repository.search(query: trimmed, page: targetPage)
            // 丢弃过期响应：只有当前提交的关键词与请求页匹配时才应用。
            guard submittedQuery == trimmed else { return }
            if targetPage <= 1 {
                items = payload.items
                page = max(1, payload.page)
            } else {
                let existingIds = Set(items.map { $0.seriesId })
                let appended = payload.items.filter { !existingIds.contains($0.seriesId) }
                items.append(contentsOf: appended)
                page = max(page + 1, payload.page)
            }
            hasMore = payload.hasMore
            phase = .loaded
        } catch let error as RepositoryError {
            if targetPage <= 1 {
                hasMore = false
                phase = .failed(error.userMessage)
            }
            // 加载更多失败：保留已有结果，不打断浏览
        } catch is CancellationError {
            // 忽略取消
        } catch {
            if targetPage <= 1 {
                hasMore = false
                phase = .failed("搜索失败，请稍后重试")
            }
        }
        loadingMore = false
    }
}

private struct SearchResultRow: View {
    let series: Series

    var body: some View {
        HStack(alignment: .top, spacing: Theme.spaceM) {
            ZStack {
                RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Theme.sidebar)
                if let url = hgSafeRemoteURL(series.coverUrl) {
                    AsyncImage(url: url) { phase in
                        switch phase {
                        case .success(let image): image.resizable().scaledToFill()
                        case .failure: Image(systemName: "photo").foregroundStyle(Theme.textMuted)
                        case .empty: ProgressView()
                        @unknown default: EmptyView()
                        }
                    }
                } else {
                    Image(systemName: "photo").foregroundStyle(Theme.textMuted)
                }
            }
            .frame(width: 60, height: 80)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))

            VStack(alignment: .leading, spacing: Theme.spaceXS) {
                Text(hgDisplayTitle(series.title))
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.textPrimary)
                    .lineLimit(2)
                if series.totalEpisodes > 0 {
                    Text("共 \(series.totalEpisodes) 集")
                        .font(.caption)
                        .foregroundStyle(Theme.textSecondary)
                }
                if !series.summary.isEmpty {
                    Text(series.summary)
                        .font(.footnote)
                        .foregroundStyle(Theme.textSecondary)
                        .lineLimit(2)
                }
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.textMuted)
                .padding(.top, Theme.spaceS)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, Theme.spaceL)
        .padding(.vertical, Theme.spaceM)
        .frame(minHeight: 44, alignment: .top)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(hgDisplayTitle(series.title))，详情")
    }
}
