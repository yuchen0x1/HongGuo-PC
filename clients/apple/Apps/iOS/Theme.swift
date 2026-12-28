// HongGuo iOS — 视觉令牌（语义对齐 DESIGN.md 的 RED CINEMA / accent 体系）与通用小组件
// 状态：源码脚手架，未编译；颜色为近似取值，待设计验收时与桌面版 token 逐项核对。

import SwiftUI
import UIKit

extension UIColor {
    convenience init(hgHex hex: UInt32) {
        let r = CGFloat((hex >> 16) & 0xFF) / 255.0
        let g = CGFloat((hex >> 8) & 0xFF) / 255.0
        let b = CGFloat(hex & 0xFF) / 255.0
        self.init(red: r, green: g, blue: b, alpha: 1.0)
    }
}

extension Color {
    /// 自适应浅/深色令牌。
    static func hgAdaptive(light: UInt32, dark: UInt32) -> Color {
        return Color(uiColor: UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(hgHex: hex)
        })
    }
}

enum Theme {
    // 画布与表面
    static let canvas = Color.hgAdaptive(light: 0xFAF9F7, dark: 0x141312)
    static let sidebar = Color.hgAdaptive(light: 0xF0EEEB, dark: 0x1A1918)
    static let surface = Color.hgAdaptive(light: 0xFFFFFF, dark: 0x1E1D1B)
    // 文字
    static let textPrimary = Color.hgAdaptive(light: 0x252523, dark: 0xF2F0EC)
    static let textSecondary = Color.hgAdaptive(light: 0x686661, dark: 0xB5B1A9)
    static let textMuted = Color.hgAdaptive(light: 0x77736C, dark: 0x8F8B83)
    // 品牌色：珊瑚红只用于选择与主要动作
    static let accent = Color.hgAdaptive(light: 0xC8383D, dark: 0xE0565B)
    static let accentHover = Color.hgAdaptive(light: 0xAE2B31, dark: 0xC94A50)
    static let accentSelection = Color.hgAdaptive(light: 0xFAE9E7, dark: 0x3A2224)
    // 状态
    static let success = Color.hgAdaptive(light: 0x33745C, dark: 0x5CA58A)
    static let danger = Color.hgAdaptive(light: 0xBA3438, dark: 0xE06A6E)
    static let border = Color.hgAdaptive(light: 0xE4E1DC, dark: 0x35322E)
    // 播放舞台（深炭）
    static let stage = Color(hgHex: 0x1A1918)

    // 间距（DESIGN.md: 4/8/12/16/20/24/32）
    static let spaceXS: CGFloat = 4
    static let spaceS: CGFloat = 8
    static let spaceM: CGFloat = 12
    static let spaceL: CGFloat = 16
    static let spaceXL: CGFloat = 24
    static let spaceXXL: CGFloat = 32

    static let posterRadius: CGFloat = 12
    static let cardRadius: CGFloat = 16
}

// MARK: - 加载阶段

enum LoadPhase: Equatable {
    case idle
    case loading
    case loaded
    case failed(String)

    var errorMessage: String? {
        if case .failed(let message) = self { return message }
        return nil
    }
}

// MARK: - 工具函数

/// 只接受 http/https 的图片地址；其余返回 nil（不加载本地文件或未知 scheme）。
func hgSafeRemoteURL(_ raw: String) -> URL? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, let url = URL(string: trimmed), let scheme = url.scheme?.lowercased() else { return nil }
    guard scheme == "https" || scheme == "http", let host = url.host, !host.isEmpty else { return nil }
    return url
}

/// 秒 → "m:ss" / "h:mm:ss"；无效或非正值返回空串。
func hgFormatDuration(_ seconds: Double) -> String {
    guard seconds.isFinite, seconds > 0 else { return "" }
    let total = Int(seconds.rounded(.down))
    let h = total / 3600
    let m = (total % 3600) / 60
    let s = total % 60
    if h > 0 { return String(format: "%d:%02d:%02d", h, m, s) }
    return String(format: "%d:%02d", m, s)
}

func hgDisplayTitle(_ title: String) -> String {
    let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? "未命名剧集" : trimmed
}

// MARK: - 状态视图（加载/空/错误）

struct StateMessageView: View {
    let systemImage: String
    let title: String
    var message: String? = nil
    var retryTitle: String? = nil
    var onRetry: (() -> Void)? = nil

    var body: some View {
        VStack(spacing: Theme.spaceM) {
            Image(systemName: systemImage)
                .font(.system(size: 34, weight: .regular))
                .foregroundStyle(Theme.textMuted)
                .accessibilityHidden(true)
            Text(title)
                .font(.headline)
                .foregroundStyle(Theme.textPrimary)
                .multilineTextAlignment(.center)
            if let message, !message.isEmpty {
                Text(message)
                    .font(.subheadline)
                    .foregroundStyle(Theme.textSecondary)
                    .multilineTextAlignment(.center)
            }
            if let retryTitle, let onRetry {
                Button(retryTitle, action: onRetry)
                    .buttonStyle(.borderedProminent)
                    .tint(Theme.accent)
                    .padding(.top, Theme.spaceXS)
            }
        }
        .padding(Theme.spaceXL)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// MARK: - 海报卡片

struct PosterCard: View {
    let series: Series
    var width: CGFloat = 132

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.spaceS) {
            ZStack {
                RoundedRectangle(cornerRadius: Theme.posterRadius, style: .continuous)
                    .fill(Theme.sidebar)
                if let url = hgSafeRemoteURL(series.coverUrl) {
                    AsyncImage(url: url) { phase in
                        switch phase {
                        case .success(let image):
                            image.resizable().scaledToFill()
                        case .failure:
                            Image(systemName: "photo")
                                .font(.title2)
                                .foregroundStyle(Theme.textMuted)
                        case .empty:
                            ProgressView()
                        @unknown default:
                            EmptyView()
                        }
                    }
                } else {
                    Image(systemName: "photo")
                        .font(.title2)
                        .foregroundStyle(Theme.textMuted)
                }
            }
            .frame(width: width, height: width * 4 / 3)
            .clipShape(RoundedRectangle(cornerRadius: Theme.posterRadius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Theme.posterRadius, style: .continuous)
                    .stroke(Theme.border, lineWidth: 0.5)
            )

            Text(hgDisplayTitle(series.title))
                .font(.footnote.weight(.medium))
                .foregroundStyle(Theme.textPrimary)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
                .frame(width: width, alignment: .leading)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel(hgDisplayTitle(series.title))
    }
}

/// 从资料库条目还原最小 Series，用于从“资料库”直接打开详情页。
func hgSeries(from item: LibraryItem) -> Series {
    return Series(
        seriesId: item.seriesId,
        title: item.title,
        coverUrl: item.coverUrl,
        summary: "",
        totalEpisodes: 0,
        sourceIds: [],
        updatedAt: item.updatedAt
    )
}
