// HongGuo tvOS — 应用入口
// 状态：源码脚手架（未编译、未上架、未在 Apple TV 实机/模拟器运行）。
// 使用方式见 Apps/tvOS/README.md：新建 tvOS App target（最低 tvOS 16，bundle id com.hongguo.app.tv），
// 把 Apps/tvOS/*.swift、Apps/iOS/ContentRepository.swift 与 Sources/HongGuoCore/*.swift 加入同一 target。

import SwiftUI

@main
struct HongGuoTvApp: App {
    private let repository: any ContentRepository = HttpContentRepository()

    var body: some Scene {
        WindowGroup {
            TVHomeView()
                .environment(\.contentRepository, repository)
                .preferredColorScheme(.dark)
        }
    }
}
