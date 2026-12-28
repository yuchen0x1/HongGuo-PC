// HongGuo iOS — /api 内容访问适配层
// - 所有响应按 { ok, data } / { ok:false, error } 信封解析（服务端契约见 CONTRACTS §5）。
// - 错误文案只使用固定的中文通用提示或经脱敏的服务端 message（剥离 URL/签名参数），
//   绝不把请求 URL、查询参数或签名播放地址写入错误文案、日志或持久化。
// - 播放地址（PlayPayload.sources[].url）只允许在内存中交给 AVPlayer，不落盘、不打印。
// 状态：源码脚手架，未编译、未在模拟器/真机运行。

import Foundation
import SwiftUI

// MARK: - 配置

enum AppConfig {
    /// 默认服务端地址（本地开发服务器端口）。真机/生产必须改为可访问的 HTTPS 地址。
    static let defaultBaseURLString = "http://127.0.0.1:8787"
    private static let defaultsKey = "hongguo.apiBaseURL"

    /// 解析顺序：环境变量 HONGGUO_API_BASE_URL → 用户设置里保存的地址 → 默认本地地址。
    static var apiBaseURL: URL {
        if let env = ProcessInfo.processInfo.environment["HONGGUO_API_BASE_URL"], let url = validatedURL(env) {
            return url
        }
        if let saved = UserDefaults.standard.string(forKey: defaultsKey), let url = validatedURL(saved) {
            return url
        }
        return validatedURL(defaultBaseURLString) ?? URL(fileURLWithPath: "/")
    }

    /// 校验并规范化服务器地址：仅允许 http/https，不允许内嵌用户名/密码，丢弃查询与片段。
    static func validatedURL(_ raw: String) -> URL? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 2048 else { return nil }
        guard let components = URLComponents(string: trimmed) else { return nil }
        guard let scheme = components.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return nil }
        guard let host = components.host, !host.isEmpty else { return nil }
        guard components.user == nil, components.password == nil else { return nil }
        var clean = URLComponents()
        clean.scheme = scheme
        clean.host = host
        clean.port = components.port
        clean.path = components.path == "/" ? "" : components.path
        return clean.url
    }

    /// 保存服务器地址（非敏感首选项）。返回是否通过校验并保存成功。
    @discardableResult
    static func setApiBaseURL(_ raw: String) -> Bool {
        guard let url = validatedURL(raw) else { return false }
        UserDefaults.standard.set(url.absoluteString, forKey: defaultsKey)
        return true
    }
}

// MARK: - 错误

enum RepositoryError: Error, Equatable {
    case invalidBaseURL
    case network
    case timeout
    case cancelled
    case invalidResponse
    case server(code: String, message: String)

    /// 面向 UI 的通用文案（不含 URL、查询参数或服务端原始堆栈）。
    var userMessage: String {
        switch self {
        case .invalidBaseURL:
            return "服务器地址无效，请在设置中检查"
        case .network:
            return "网络连接失败，请检查网络后重试"
        case .timeout:
            return "请求超时，请稍后重试"
        case .cancelled:
            return "请求已取消"
        case .invalidResponse:
            return "服务器返回了无法识别的内容"
        case .server(let code, let message):
            return message.isEmpty ? RepositoryError.message(for: code) : message
        }
    }

    var isRetryable: Bool {
        switch self {
        case .network, .timeout:
            return true
        case .server(let code, _):
            return code == "NETWORK_ERROR" || code == "TIMEOUT" || code == "RATE_LIMITED" || code == "UPSTREAM_ERROR"
        default:
            return false
        }
    }

    static func message(for code: String) -> String {
        switch code {
        case "CANCELLED": return "请求已取消"
        case "VALIDATION_ERROR": return "请求参数无效"
        case "NOT_FOUND": return "请求的内容不存在"
        case "CONFLICT": return "数据存在冲突"
        case "NETWORK_ERROR": return "网络连接失败，请检查网络后重试"
        case "TIMEOUT": return "请求超时，请稍后重试"
        case "UPSTREAM_ERROR": return "上游服务暂时不可用"
        case "AUTH_REQUIRED": return "需要登录后继续"
        case "PERMISSION_DENIED": return "没有执行该操作的权限"
        case "RATE_LIMITED": return "请求过于频繁，请稍后重试"
        case "UNSUPPORTED": return "当前平台不支持该功能"
        case "CAPABILITY_UNAVAILABLE": return "当前设备不提供该能力"
        case "QUALITY_UNAVAILABLE": return "所选清晰度暂不可用"
        case "STORAGE_ERROR": return "本地存储读写失败"
        case "SECURE_STORE_UNAVAILABLE": return "系统安全存储不可用"
        case "PROTOCOL_INCOMPATIBLE": return "协议版本不兼容"
        case "NOT_IMPLEMENTED": return "功能尚未实现"
        case "CURSOR_EXPIRED": return "同步游标已过期，需要重新获取快照"
        case "INTERNAL": return "操作失败，请稍后重试"
        default: return "操作失败，请稍后重试"
        }
    }
}

// MARK: - 响应载荷

struct HomeSection: Decodable, Sendable, Identifiable, Equatable {
    let id: String
    let title: String
    let items: [Series]
}

struct HomePayload: Decodable, Sendable, Equatable {
    let sections: [HomeSection]
}

struct SearchPayload: Decodable, Sendable, Equatable {
    let items: [Series]
    let page: Int
    let pageSize: Int
    let hasMore: Bool

    enum CodingKeys: String, CodingKey { case items, page, pageSize, hasMore }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        items = (try? c.decodeIfPresent([Series].self, forKey: .items)) ?? []
        page = (try? c.decodeIfPresent(Int.self, forKey: .page)) ?? 1
        pageSize = (try? c.decodeIfPresent(Int.self, forKey: .pageSize)) ?? 20
        hasMore = (try? c.decodeIfPresent(Bool.self, forKey: .hasMore)) ?? false
    }
}

struct SeriesDetailPayload: Decodable, Sendable, Equatable {
    let series: Series
    let episodes: [Episode]

    enum CodingKeys: String, CodingKey { case series, episodes }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        series = try c.decode(Series.self, forKey: .series)
        episodes = (try? c.decodeIfPresent([Episode].self, forKey: .episodes)) ?? []
    }
}

/// 播放线路。url 为带签名/时效的地址：仅用于 AVPlayer，不写入错误文案、日志或本地存储。
struct PlaySource: Decodable, Sendable, Equatable {
    let url: String
    let type: String
    let quality: String
    let label: String?

    enum CodingKeys: String, CodingKey { case url, type, quality, label }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        url = (try? c.decodeIfPresent(String.self, forKey: .url)) ?? ""
        type = (try? c.decodeIfPresent(String.self, forKey: .type)) ?? "other"
        quality = (try? c.decodeIfPresent(String.self, forKey: .quality)) ?? "auto"
        label = try? c.decodeIfPresent(String.self, forKey: .label)
    }
}

struct PlayPayload: Decodable, Sendable, Equatable {
    let seriesId: String
    let vid: String
    let sources: [PlaySource]
    let expiresAt: Double?

    enum CodingKeys: String, CodingKey { case seriesId, vid, sources, expiresAt }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        seriesId = (try? c.decodeIfPresent(String.self, forKey: .seriesId)) ?? ""
        vid = (try? c.decodeIfPresent(String.self, forKey: .vid)) ?? ""
        sources = (try? c.decodeIfPresent([PlaySource].self, forKey: .sources)) ?? []
        expiresAt = try? c.decodeIfPresent(Double.self, forKey: .expiresAt)
    }
}

// MARK: - 协议

protocol ContentRepository: Sendable {
    func home() async throws -> HomePayload
    func search(query: String, page: Int) async throws -> SearchPayload
    func series(seriesId: String) async throws -> SeriesDetailPayload
    func play(seriesId: String, vid: String, quality: String) async throws -> PlayPayload
}

// MARK: - HTTP 实现

struct HttpContentRepository: ContentRepository {
    private let baseURLProvider: @Sendable () -> URL
    private let session: URLSession

    /// - Parameter baseURL: 传入固定地址；nil 时每次请求动态读取 AppConfig.apiBaseURL（设置页改地址后立即生效）。
    init(baseURL: URL? = nil) {
        if let baseURL {
            self.baseURLProvider = { baseURL }
        } else {
            self.baseURLProvider = { AppConfig.apiBaseURL }
        }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 15
        configuration.timeoutIntervalForResource = 30
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        self.session = URLSession(configuration: configuration)
    }

    func home() async throws -> HomePayload {
        return try await get(path: "api/catalog/home", queryItems: [])
    }

    func search(query: String, page: Int = 1) async throws -> SearchPayload {
        let items = [
            URLQueryItem(name: "q", value: query),
            URLQueryItem(name: "page", value: String(max(1, page))),
        ]
        return try await get(path: "api/search", queryItems: items)
    }

    func series(seriesId: String) async throws -> SeriesDetailPayload {
        return try await get(path: "api/series/\(Self.encodePathComponent(seriesId))", queryItems: [])
    }

    func play(seriesId: String, vid: String, quality: String = "auto") async throws -> PlayPayload {
        let items = [
            URLQueryItem(name: "vid", value: vid),
            URLQueryItem(name: "quality", value: quality),
        ]
        return try await get(path: "api/series/\(Self.encodePathComponent(seriesId))/play", queryItems: items)
    }

    // MARK: 私有

    private static func encodePathComponent(_ raw: String) -> String {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: "/?#%")
        return raw.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
    }

    /// 脱敏服务端错误文案：剥离 URL（可能含签名参数）、压缩空白、截断长度。
    static func sanitize(_ message: String?, fallback: String) -> String {
        guard let raw = message, !raw.isEmpty else { return fallback }
        var text = raw
        if let regex = try? NSRegularExpression(pattern: "https?://\\S+", options: [.caseInsensitive]) {
            let range = NSRange(text.startIndex..<text.endIndex, in: text)
            text = regex.stringByReplacingMatches(in: text, options: [], range: range, withTemplate: "[链接已隐藏]")
        }
        text = text.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return fallback }
        if text.count > 240 { text = String(text.prefix(240)) }
        return text
    }

    private func get<T: Decodable>(path: String, queryItems: [URLQueryItem]) async throws -> T {
        let base = baseURLProvider()
        guard base.scheme == "http" || base.scheme == "https", let host = base.host, !host.isEmpty else {
            throw RepositoryError.invalidBaseURL
        }
        let endpoint = base.appendingPathComponent(path, isDirectory: false)
        var url = endpoint
        if !queryItems.isEmpty {
            guard var components = URLComponents(url: endpoint, resolvingAgainstBaseURL: false) else {
                throw RepositoryError.invalidBaseURL
            }
            components.queryItems = queryItems
            guard let composed = components.url else { throw RepositoryError.invalidBaseURL }
            url = composed
        }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("hongguo-ios-scaffold/0.1.0", forHTTPHeaderField: "User-Agent")

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch is CancellationError {
            throw RepositoryError.cancelled
        } catch let error as URLError {
            switch error.code {
            case .cancelled:
                throw RepositoryError.cancelled
            case .timedOut:
                throw RepositoryError.timeout
            default:
                throw RepositoryError.network
            }
        } catch {
            throw RepositoryError.network
        }

        guard let http = response as? HTTPURLResponse else { throw RepositoryError.invalidResponse }
        let decoder = JSONDecoder()

        if let envelope = try? decoder.decode(ApiEnvelope<T>.self, from: data) {
            if envelope.ok, let payload = envelope.data {
                return payload
            }
            if !envelope.ok {
                let code = envelope.error?.code ?? "INTERNAL"
                let fallback = RepositoryError.message(for: code)
                let message = Self.sanitize(envelope.error?.message, fallback: fallback)
                throw RepositoryError.server(code: code, message: message)
            }
        }

        switch http.statusCode {
        case 200...299:
            throw RepositoryError.invalidResponse
        case 401:
            throw RepositoryError.server(code: "AUTH_REQUIRED", message: RepositoryError.message(for: "AUTH_REQUIRED"))
        case 403:
            throw RepositoryError.server(code: "PERMISSION_DENIED", message: RepositoryError.message(for: "PERMISSION_DENIED"))
        case 404:
            throw RepositoryError.server(code: "NOT_FOUND", message: RepositoryError.message(for: "NOT_FOUND"))
        case 429:
            throw RepositoryError.server(code: "RATE_LIMITED", message: RepositoryError.message(for: "RATE_LIMITED"))
        case 500...599:
            throw RepositoryError.server(code: "UPSTREAM_ERROR", message: RepositoryError.message(for: "UPSTREAM_ERROR"))
        default:
            throw RepositoryError.invalidResponse
        }
    }
}

// MARK: - 信封

private struct ApiErrorBody: Decodable {
    let code: String?
    let message: String?
    let retryable: Bool?
}

private struct ApiEnvelope<T: Decodable>: Decodable {
    let ok: Bool
    let data: T?
    let error: ApiErrorBody?
}

// MARK: - SwiftUI 环境注入

private struct ContentRepositoryKey: EnvironmentKey {
    static let defaultValue: any ContentRepository = HttpContentRepository()
}

extension EnvironmentValues {
    var contentRepository: any ContentRepository {
        get { self[ContentRepositoryKey.self] }
        set { self[ContentRepositoryKey.self] = newValue }
    }
}
