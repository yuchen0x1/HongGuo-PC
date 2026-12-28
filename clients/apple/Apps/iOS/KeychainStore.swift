// HongGuo iOS — Keychain 安全存储封装（Security 框架）
// 用途：保存 HongGuo Sync 同步令牌、官方账号会话密文（Cookie/令牌）等凭据。
// 安全约束（docs/cross-platform-architecture.md §4.4）：
// - 只写 Keychain；任何失败都向上抛出 KeychainError，调用方必须提示重新登录/取消同步。
// - 绝不回退到 UserDefaults、JSON 文件、日志或任何明文位置。
// - kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly：不随 iCloud Keychain 漂移、不进入备份恢复的其他设备。
// - 不把凭据写入错误文案/日志；错误只暴露 OSStatus。
// 状态：源码脚手架，未编译、未在真机验证 Keychain 行为。

import Foundation
import Security

enum KeychainError: Error, Equatable {
    /// Security 框架返回的非成功状态（不包含任何凭据内容）。
    case unexpectedStatus(OSStatus)
    /// 取出的数据不是期望的类型。
    case dataConversionFailed

    var userMessage: String {
        switch self {
        case .unexpectedStatus:
            return "系统安全存储暂不可用，请稍后重试或重新登录"
        case .dataConversionFailed:
            return "系统安全存储中的凭据格式异常，请重新登录"
        }
    }
}

final class KeychainStore {
    /// 默认实例：service 为应用 bundle id 前缀，账号名约定见下方常量。
    static let shared = KeychainStore()

    /// 同步令牌账号名（HongGuo Sync 设备令牌；P10 接入前不使用）。
    static let syncTokenAccount = "sync.token"
    /// 官方账号会话密文账号名（Cookie/令牌的加密载荷）。
    static let officialSessionAccount = "account.official.session"
    /// 同步安装级 deviceId（首次注册后保存；安全存储不可用时不注册、不上传）。
    static let syncDeviceIdAccount = "sync.deviceId"

    private let service: String
    private let accessGroup: String?

    init(service: String = "com.hongguo.app.secure", accessGroup: String? = nil) {
        self.service = service
        self.accessGroup = accessGroup
    }

    // MARK: 基础读写

    /// 保存（新增或更新）Data。失败抛错，不降级。
    func setData(_ data: Data, account: String) throws {
        var query = baseQuery(account: account)
        // 先尝试更新已存在条目；不存在再新增，避免 SecItemAdd 的 errSecDuplicateItem。
        let updateAttributes: [String: Any] = [kSecValueData as String: data]
        let updateStatus = SecItemUpdate(query as CFDictionary, updateAttributes as CFDictionary)
        if updateStatus == errSecSuccess {
            return
        }
        if updateStatus != errSecItemNotFound {
            throw KeychainError.unexpectedStatus(updateStatus)
        }
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let addStatus = SecItemAdd(query as CFDictionary, nil)
        guard addStatus == errSecSuccess else {
            throw KeychainError.unexpectedStatus(addStatus)
        }
    }

    /// 读取 Data；不存在返回 nil；其他错误抛错。
    func data(account: String) throws -> Data? {
        var query = baseQuery(account: account)
        query[kSecReturnData as String] = kCFBooleanTrue
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound {
            return nil
        }
        guard status == errSecSuccess else {
            throw KeychainError.unexpectedStatus(status)
        }
        guard let data = item as? Data else {
            throw KeychainError.dataConversionFailed
        }
        return data
    }

    /// 删除条目；不存在视为成功（幂等）。
    func remove(account: String) throws {
        let query = baseQuery(account: account)
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KeychainError.unexpectedStatus(status)
        }
    }

    func contains(account: String) -> Bool {
        var query = baseQuery(account: account)
        query[kSecReturnAttributes as String] = kCFBooleanTrue
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        let status = SecItemCopyMatching(query as CFDictionary, nil)
        return status == errSecSuccess
    }

    // MARK: 字符串便捷方法（调用方自行保证是密文/令牌，不传明文密码）

    func setString(_ value: String, account: String) throws {
        guard let data = value.data(using: .utf8) else {
            throw KeychainError.dataConversionFailed
        }
        try setData(data, account: account)
    }

    func string(account: String) throws -> String? {
        guard let data = try data(account: account) else { return nil }
        guard let text = String(data: data, encoding: .utf8) else {
            throw KeychainError.dataConversionFailed
        }
        return text
    }

    // MARK: 自检

    /// 安全存储可用性探测：写入并立即删除一个无关的探针条目。失败返回 false（调用方必须按“安全存储不可用”处理）。
    func probeAvailability() -> Bool {
        let probeAccount = "diagnostics.probe"
        let probeValue = Data("probe".utf8)
        do {
            try setData(probeValue, account: probeAccount)
            let readBack = try data(account: probeAccount)
            try remove(account: probeAccount)
            return readBack == probeValue
        } catch {
            try? remove(account: probeAccount)
            return false
        }
    }

    // MARK: 私有

    private func baseQuery(account: String) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            // 不参与 iCloud Keychain 同步：密文不跨设备复制冒充原设备。
            kSecAttrSynchronizable as String: kCFBooleanFalse as Any,
        ]
        if let accessGroup, !accessGroup.isEmpty {
            query[kSecAttrAccessGroup as String] = accessGroup
        }
        return query
    }
}
