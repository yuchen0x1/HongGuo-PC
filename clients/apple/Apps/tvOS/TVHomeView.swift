// HongGuo tvOS — 10 英尺独立首页（不是手机 TabView 的放大版）
// 布局：顶部栏（应用名 + 当前栏目说明）+ 内容架（ScrollView(.horizontal) + LazyHGrid 双行海报）。
// 焦点：@FocusState 管理当前聚焦卡片；卡片有清晰焦点态（放大 + 白色描边 + 投影）；焦点记忆写入 UserDefaults，
// 下次启动/返回首页时恢复到上次聚焦的卡片（若该卡片仍存在）。
// 状态：源码脚手架，未编译、未在 Apple TV 实机验证遥控器焦点与焦点记忆。

import SwiftUI
import Combine

// MARK: - 路由

struct TVRoute: Hashable {
    let seriesId: String
    let initialVid: String
    let title: String
}

// MARK: - 焦点记忆

enum TVFocusMemory {
    private static let key = "tv.focus.lastItemId"

    static func load() -> String? {
        let value = UserDefaults.standard.string(forKey: key)
        if let value, !value.isEmpty { return value }
        return nil
    }

    static func save(_ itemId: String) {
        guard !itemId.isEmpty else { return }
        UserDefaults.standard.set(itemId, forKey: key)
    }
}

// MARK: - 首页数据模型

enum TVLoadPhase: Equatable {
    case loading
    case loaded
    case failed(String)
}

final class TVHomeModel: ObservableObject {
    @Published private(set) var sections: [HomeSection] = []
    @Published private(set) var phase: TVLoadPhase = .loading

    func load(repository: any ContentRepository) async {
        await MainActor.run { self.phase = .loading }
        do {
            let payload = try await repository.home()
            await MainActor.run {
                self.sections = payload.sections
                self.phase = .loaded
            }
        } catch let error as RepositoryError {
            let message = error.userMessage
            await MainActor.run { self.phase = .failed(message) }
        } catch {
            await MainActor.run { self.phase = .failed("加载失败，请稍后重试") }
        }
    }
}

// MARK: - 首页

struct TVHomeView: View {
    @Environment(\.contentRepository) private var repository
    @StateObject private var model = TVHomeModel()
    @State private var path: [TVRoute] = []
    // 焦点记忆：记录当前聚焦卡片 ID（"sectionId::seriesId"）。
    @FocusState private var focusedItemId: String?

    var body: some View {
        NavigationStack(path: $path) {
            ZStack {
                TVTheme.background.ignoresSafeArea()
                VStack(alignment: .leading, spacing: 0) {
                    topBar
                    content
                }
            }
            .navigationDestination(for: TVRoute.self) { route in
                TVPlayerView(route: route)
            }
        }
        .task {
            await model.load(repository: repository)
        }
        .onChange(of: model.phase) { newPhase in
            if newPhase == .loaded {
                restoreFocus()
            }
        }
        .onChange(of: focusedItemId) { newValue in
            if let newValue {
                TVFocusMemory.save(newValue)
            }
        }
    }

    // MARK: 顶部栏（10 英尺）

    private var topBar: some View {
        HStack(alignment: .firstTextBaseline, spacing: 24) {
            Text("红果短剧")
                .font(.system(size: 40, weight: .heavy))
                .foregroundStyle(TVTheme.textPrimary)
            Text("首页")
                .font(.system(size: 26, weight: .bold))
                .foregroundStyle(TVTheme.textPrimary)
                .padding(.horizontal, 18)
                .padding(.vertical, 8)
                .background(TVTheme.accent, in: Capsule())
            Spacer()
            Text("内容由服务端 /api 提供 · 未登录 · 同步未接入")
                .font(.system(size: 20, weight: .regular))
                .foregroundStyle(TVTheme.textSecondary)
        }
        .padding(.horizontal, 80)
        .padding(.top, 56)
        .padding(.bottom, 28)
    }

    // MARK: 内容区

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .loading:
            TVNoticeView(title: "正在加载首页…", message: nil, retry: nil)
        case .failed(let message):
            TVNoticeView(title: "首页加载失败", message: message, retry: {
                Task { await model.load(repository: repository) }
            })
        case .loaded:
            if model.sections.isEmpty || model.sections.allSatisfy({ $0.items.isEmpty }) {
                TVNoticeView(title: "暂无内容", message: "服务端尚未返回任何片单；电视端不伪造或内置剧集。", retry: {
                    Task { await model.load(repository: repository) }
                })
            } else {
                shelves
            }
        }
    }

    private var shelves: some View {
        ScrollView(.vertical, showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: 56) {
                ForEach(model.sections) { section in
                    if !section.items.isEmpty {
                        shelf(section)
                    }
                }
            }
            .padding(.vertical, 12)
        }
    }

    private func shelf(_ section: HomeSection) -> some View {
        VStack(alignment: .leading, spacing: 20) {
            Text(section.title.isEmpty ? "推荐" : section.title)
                .font(.system(size: 32, weight: .bold))
                .foregroundStyle(TVTheme.textPrimary)
                .padding(.horizontal, 80)

            // 横向内容架 + 双行 LazyHGrid（每列两张海报）
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHGrid(rows: [
                    GridItem(.fixed(TVTheme.cardHeight), spacing: 24),
                    GridItem(.fixed(TVTheme.cardHeight), spacing: 24),
                ], spacing: 32) {
                    ForEach(section.items) { series in
                        TVPosterCard(
                            series: series,
                            isFocused: focusedItemId == focusId(sectionId: section.id, seriesId: series.seriesId),
                            onSelect: {
                                path.append(TVRoute(seriesId: series.seriesId, initialVid: "", title: series.title))
                            }
                        )
                        .focused($focusedItemId, equals: focusId(sectionId: section.id, seriesId: series.seriesId))
                    }
                }
                .padding(.horizontal, 80)
                .padding(.vertical, 24)
            }
        }
    }

    // MARK: 焦点

    private func focusId(sectionId: String, seriesId: String) -> String {
        return "\(sectionId)::\(seriesId)"
    }

    /// 所有可选卡片的焦点 ID（按渲染顺序）。
    private func allFocusIds() -> [String] {
        var ids: [String] = []
        for section in model.sections where !section.items.isEmpty {
            for series in section.items {
                ids.append(focusId(sectionId: section.id, seriesId: series.seriesId))
            }
        }
        return ids
    }

    /// 恢复上次聚焦的卡片；若已不存在（片单变化），回到第一张卡片。
    private func restoreFocus() {
        let ids = allFocusIds()
        guard let first = ids.first else {
            focusedItemId = nil
            return
        }
        let target: String
        if let saved = TVFocusMemory.load(), ids.contains(saved) {
            target = saved
        } else {
            target = first
        }
        // 等卡片完成布局后再设置焦点，避免聚焦到尚未挂载的视图。
        DispatchQueue.main.async {
            focusedItemId = target
            TVFocusMemory.save(target)
        }
    }
}

// MARK: - 海报卡片（10 英尺）

struct TVPosterCard: View {
    let series: Series
    let isFocused: Bool
    let onSelect: () -> Void

    var body: some View {
        Button(action: onSelect) {
            VStack(alignment: .leading, spacing: 12) {
                ZStack {
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .fill(TVTheme.surface)
                    if let url = hgSafeRemoteURL(series.coverUrl) {
                        AsyncImage(url: url) { phase in
                            switch phase {
                            case .success(let image): image.resizable().scaledToFill()
                            case .failure:
                                Image(systemName: "photo")
                                    .font(.system(size: 44))
                                    .foregroundStyle(TVTheme.textMuted)
                            case .empty:
                                ProgressView()
                            @unknown default:
                                EmptyView()
                            }
                        }
                    } else {
                        Image(systemName: "photo")
                            .font(.system(size: 44))
                            .foregroundStyle(TVTheme.textMuted)
                    }
                }
                .frame(width: TVTheme.posterWidth, height: TVTheme.posterHeight)
                .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))

                Text(hgDisplayTitle(series.title))
                    .font(.system(size: 24, weight: .medium))
                    .foregroundStyle(TVTheme.textPrimary)
                    .lineLimit(1)
                    .frame(width: TVTheme.posterWidth, alignment: .leading)
            }
            .padding(12)
            .background(
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .fill(isFocused ? TVTheme.surface : Color.clear)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .stroke(isFocused ? TVTheme.focusRing : Color.clear, lineWidth: 6)
            )
            .scaleEffect(isFocused ? 1.06 : 1.0)
            .shadow(color: isFocused ? Color.black.opacity(0.55) : Color.clear, radius: 26, x: 0, y: 14)
            .animation(.easeOut(duration: 0.16), value: isFocused)
        }
        // 自定义焦点态（缩放 + 描边），关闭系统默认高亮避免叠加双重效果。
        .buttonStyle(.plain)
        .accessibilityLabel(hgDisplayTitle(series.title))
    }
}

// MARK: - 通用提示

struct TVNoticeView: View {
    let title: String
    let message: String?
    var retry: (() -> Void)?

    var body: some View {
        VStack(spacing: 24) {
            Text(title)
                .font(.system(size: 34, weight: .bold))
                .foregroundStyle(TVTheme.textPrimary)
            if let message, !message.isEmpty {
                Text(message)
                    .font(.system(size: 24))
                    .foregroundStyle(TVTheme.textSecondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 900)
            }
            if let retry {
                Button("重试", action: retry)
                    .font(.system(size: 26, weight: .semibold))
                    .padding(.horizontal, 36)
                    .padding(.vertical, 14)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(80)
    }
}

// MARK: - tvOS 视觉令牌（10 英尺：大字号、高对比、深色背景）

enum TVTheme {
    static let background = Color(red: 0.055, green: 0.051, blue: 0.047) // 近似 #0E0D0C
    static let surface = Color(red: 0.118, green: 0.110, blue: 0.102)    // 近似 #1E1C1A
    static let textPrimary = Color(red: 0.957, green: 0.945, blue: 0.925) // 近似 #F4F1EC
    static let textSecondary = Color(red: 0.710, green: 0.694, blue: 0.659) // 近似 #B5B1A8
    static let textMuted = Color(red: 0.561, green: 0.545, blue: 0.510)   // 近似 #8F8B82
    static let accent = Color(red: 0.878, green: 0.337, blue: 0.357)      // 近似 #E0565B（深色背景下的品牌红）
    static let focusRing = Color(red: 0.957, green: 0.945, blue: 0.925)
    static let posterWidth: CGFloat = 240
    static let posterHeight: CGFloat = 320
    static let cardHeight: CGFloat = 408
}
