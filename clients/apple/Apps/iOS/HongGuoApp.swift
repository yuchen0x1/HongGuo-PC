// HongGuo iOS — 应用入口
// 状态：源码脚手架（未编译、未上真机、未上架）。使用方式见 README.md：
// 在 Xcode 新建 iOS App target（最低 iOS 16，bundle id com.hongguo.app），把 Apps/iOS/*.swift
// 与 Sources/HongGuoCore/*.swift 加入同一 target（同一模块，无需 import HongGuoCore）。

import SwiftUI

@main
struct HongGuoApp: App {
    @StateObject private var library = LibraryStore()
    private let repository: any ContentRepository = HttpContentRepository()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(library)
                .environment(\.contentRepository, repository)
                .preferredColorScheme(Self.preferredScheme(for: library.settings.theme))
        }
    }

    /// 设置中的主题偏好映射为系统外观；"system" 跟随系统。
    static func preferredScheme(for theme: String) -> ColorScheme? {
        switch theme {
        case "light": return .light
        case "dark": return .dark
        default: return nil
        }
    }
}
