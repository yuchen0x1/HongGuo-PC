// HongGuo iOS — 根导航
// 紧凑宽度（iPhone 竖屏 / 分屏窄栏）：TabView 四个标签页（首页 / 搜索 / 资料库 / 设置）。
// 常规宽度（iPad 全屏 / 横屏）：NavigationSplitView 侧栏 + 详情多栏布局。
// 触屏优先：最小点击区域 44pt，列表行高充足，状态（加载/空/错误）明确。
// 状态：源码脚手架，未编译、未在 iPad 多窗口/分屏实机验证。

import SwiftUI

enum AppSection: String, CaseIterable, Identifiable, Hashable {
    case home
    case search
    case library
    case settings

    var id: String { rawValue }

    var title: String {
        switch self {
        case .home: return "首页"
        case .search: return "搜索"
        case .library: return "资料库"
        case .settings: return "设置"
        }
    }

    var systemImage: String {
        switch self {
        case .home: return "house"
        case .search: return "magnifyingglass"
        case .library: return "books.vertical"
        case .settings: return "gearshape"
        }
    }
}

struct RootView: View {
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @State private var selection: AppSection = .home

    var body: some View {
        Group {
            if horizontalSizeClass == .regular {
                RegularRootView(selection: $selection)
            } else {
                CompactRootView(selection: $selection)
            }
        }
        .tint(Theme.accent)
    }
}

// MARK: - 紧凑布局（iPhone）

private struct CompactRootView: View {
    @Binding var selection: AppSection

    var body: some View {
        TabView(selection: $selection) {
            NavigationStack { HomeView() }
                .tabItem { Label(AppSection.home.title, systemImage: AppSection.home.systemImage) }
                .tag(AppSection.home)

            NavigationStack { SearchView() }
                .tabItem { Label(AppSection.search.title, systemImage: AppSection.search.systemImage) }
                .tag(AppSection.search)

            NavigationStack { LibraryView() }
                .tabItem { Label(AppSection.library.title, systemImage: AppSection.library.systemImage) }
                .tag(AppSection.library)

            NavigationStack { SettingsView() }
                .tabItem { Label(AppSection.settings.title, systemImage: AppSection.settings.systemImage) }
                .tag(AppSection.settings)
        }
    }
}

// MARK: - 常规宽度布局（iPad / 多栏）

private struct RegularRootView: View {
    @Binding var selection: AppSection

    var body: some View {
        NavigationSplitView {
            List(AppSection.allCases, selection: optionalSelection) { section in
                Label(section.title, systemImage: section.systemImage)
                    .font(.body.weight(selection == section ? .semibold : .regular))
                    .foregroundStyle(selection == section ? Theme.accent : Theme.textPrimary)
                    .tag(section)
                    .frame(minHeight: 44, alignment: .leading)
                    .listRowBackground(selection == section ? Theme.accentSelection : Theme.sidebar)
            }
            .listStyle(.sidebar)
            .scrollContentBackground(.hidden)
            .background(Theme.sidebar)
            .navigationTitle("红果短剧")
        } detail: {
            NavigationStack {
                switch selection {
                case .home: HomeView()
                case .search: SearchView()
                case .library: LibraryView()
                case .settings: SettingsView()
                }
            }
        }
        .navigationSplitViewStyle(.balanced)
    }

    /// List 单选绑定：把 AppSection? 映射到 AppSection，取消选中时保持当前页。
    private var optionalSelection: Binding<AppSection?> {
        Binding(
            get: { selection },
            set: { newValue in
                if let newValue { selection = newValue }
            }
        )
    }
}
