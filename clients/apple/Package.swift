// swift-tools-version: 5.9
// HongGuoCore：纯规则库（模型 / 实体 ID / 设置白名单 / 播放规则 / 同步排序原语）。
// 仅依赖 Foundation，不导入 UIKit/SwiftUI，因此可同时在 macOS（swift test）与 iOS/tvOS 目标中编译。
// 注意：当前环境没有 Xcode / Swift 工具链，本包尚未编译、未运行测试。

import PackageDescription

let package = Package(
    name: "HongGuoCore",
    platforms: [
        .macOS(.v13),
        .iOS(.v16),
        .tvOS(.v16),
    ],
    products: [
        .library(name: "HongGuoCore", targets: ["HongGuoCore"]),
    ],
    targets: [
        .target(
            name: "HongGuoCore",
            path: "Sources/HongGuoCore"
        ),
        .testTarget(
            name: "HongGuoCoreTests",
            dependencies: ["HongGuoCore"],
            path: "Tests/HongGuoCoreTests"
        ),
    ]
)
