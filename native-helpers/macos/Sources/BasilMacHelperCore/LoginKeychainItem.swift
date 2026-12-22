import Foundation
import Security

/// Port of the client's `LoginKeychainItems`: generic-password items addressed by account alone, so the helper reads and writes the very item `CredentialVault` (`com.basil.mcpTokenVault`) already holds instead of a second store.
public final class LoginKeychainItem: @unchecked Sendable {
    public enum ReadResult: Equatable {
        case found(String)
        case missing
        /// The item exists but could not be read, for example because the person chose Deny. Never treat this as an empty vault.
        case unreadable
    }

    private let useSystemKeychain: Bool
    private var memoryStore: [String: String] = [:]
    private let lock = NSLock()

    public init(useSystemKeychain: Bool) {
        self.useSystemKeychain = useSystemKeychain
    }

    public func read(key: String) -> ReadResult {
        lock.lock()
        defer { lock.unlock() }
        guard useSystemKeychain else {
            return memoryStore[key].map(ReadResult.found) ?? .missing
        }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccount as String: key,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecSuccess, let data = result as? Data, let value = String(data: data, encoding: .utf8) {
            return .found(value)
        }
        if status != errSecItemNotFound {
            return .unreadable
        }
        if let migrated = migrateProtectedItemLocked(key: key) {
            return .found(migrated)
        }
        return existsLocked(key: key) ? .unreadable : .missing
    }

    public func write(key: String, value: String) throws {
        lock.lock()
        defer { lock.unlock() }
        try writeLocked(key: key, value: value)
    }

    public func delete(key: String) {
        lock.lock()
        defer { lock.unlock() }
        guard useSystemKeychain else {
            memoryStore[key] = nil
            return
        }
        deleteLocked(key: key)
    }

    private func writeLocked(key: String, value: String) throws {
        guard useSystemKeychain else {
            memoryStore[key] = value
            return
        }
        guard let data = value.data(using: .utf8) else { return }
        deleteLocked(key: key)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccount as String: key,
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw NSError(domain: "LoginKeychainItem", code: Int(status), userInfo: [NSLocalizedDescriptionKey: "Keychain write failed (status \(status))"])
        }
    }

    private func existsLocked(key: String) -> Bool {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccount as String: key,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        return SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess
    }

    private func deleteLocked(key: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccount as String: key,
        ]
        SecItemDelete(query as CFDictionary)
        var protectedQuery = query
        protectedQuery[kSecUseDataProtectionKeychain as String] = true
        SecItemDelete(protectedQuery as CFDictionary)
    }

    /// An item left in the data protection Keychain by earlier builds is read once and rewritten to the login Keychain, as the client does.
    private func migrateProtectedItemLocked(key: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccount as String: key,
            kSecUseDataProtectionKeychain as String: true,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data,
              let value = String(data: data, encoding: .utf8) else {
            return nil
        }
        try? writeLocked(key: key, value: value)
        return value
    }
}
