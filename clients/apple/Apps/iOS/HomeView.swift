// HongGuo iOS — 首页（内容架）
// 数据：GET /api/catalog/home → ok({ sections: [{ id, title, items: Series[] }] })。
// 状态：加载中 / 空（不伪造内容）/ 失败（脱敏文案 + 重试）/ 已加载。
// 状态：源码脚手架，未编译、未连接真实服务端验证。

import SwiftUI

struct HomeView: View {
    @Environment(\.contentRepository) private var repository
    @State private var phase: LoadPhase = .idle
    @State private var sections: [HomeSection] = []

    var body: some View {
        ScrollView {
            content
                .padding(.vertical, Theme.spaceL)
        }
        .background(Theme.canvas.ignoresSafeArea())
        .navigationTitle("红果短剧")
        .task {
            if phase == .idle {
                await reload()
            }
        }
        .refreshable {
            await reload()
        }
    }

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .idle, .loading:
            StateMessageView(systemImage: "play.rectangle", title: "正在加载首页…", message: nil)
                .frame(minHeight: 360)
        case .failed(let message):
            StateMessageView(
                systemImage: "wifi.exclamationmark",
                title: "首页加载失败",
                message: message,
                retryTitle: "重试",
                onRetry: { Task { await reload() } }
            )
            .frame(minHeight: 360)
        case .loaded:
            if sections.isEmpty {
                StateMessageView(
                    systemImage: "rectangle.stack",
                    title: "暂无内容",
                    message: "服务端尚未返回任何片单。本应用不伪造或内置任何剧集内容。",
                    retryTitle: "重新加载",
                    onRetry: { Task { await reload() } }
                )
                .frame(minHeight: 360)
            } else {
                LazyVStack(alignment: .leading, spacing: Theme.spaceXL) {
                    ForEach(sections) { section in
                        HomeShelfView(section: section)
                    }
                }
            }
        }
    }

    @MainActor
    private func reload() async {
        phase = .loading
        do {
            let payload = try await repository.home()
            sections = payload.sections
            phase = .loaded
        } catch let error as RepositoryError {
            phase = .failed(error.userMessage)
        } catch is CancellationError {
            // 视图离开导致的取消：不改状态
        } catch {
            phase = .failed("加载失败，请稍后重试")
        }
    }
}

private struct HomeShelfView: View {
    let section: HomeSection

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.spaceM) {
            Text(section.title.isEmpty ? "推荐" : section.title)
                .font(.title3.weight(.semibold))
                .foregroundStyle(Theme.textPrimary)
                .padding(.horizontal, Theme.spaceL)

            if section.items.isEmpty {
                Text("该片单暂时为空")
                    .font(.subheadline)
                    .foregroundStyle(Theme.textSecondary)
                    .padding(.horizontal, Theme.spaceL)
                    .frame(minHeight: 44, alignment: .leading)
            } else {
                ScrollView(.horizontal, showsIndicators: false) {
                    LazyHStack(alignment: .top, spacing: Theme.spaceM) {
                        ForEach(section.items) { series in
                            NavigationLink {
                                SeriesDetailView(series: series)
                            } label: {
                                PosterCard(series: series)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, Theme.spaceL)
                    .padding(.vertical, Theme.spaceXS)
                }
            }
        }
    }
}
