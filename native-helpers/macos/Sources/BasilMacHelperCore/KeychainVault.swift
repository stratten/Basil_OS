import Foundation
import Security

/// Single-item macOS Keychain vault preserving Basil's one-prompt Keychain design.
/// Supports an isolated in-memory backing store for unit tests so tests never touch the user's Keychain.
public final class MacKeychainVault: @unchecked Sendable {
    private let service: String
    private let account: String
    private let useSystemKeychain: Bool
    private var memoryStore: [String: [String: String]] = [:]
    private let lock = NSLock()

    public init(
        service: String = "com.basil.client.vault",
        account: String = "basil-vault-v1",
        useSystemKeychain: Bool = true
    ) {
        self.service = service
        self.account = account
        self.useSystemKeychain = useSystemKeychain
    }

    public func getItem(namespace: String, key: String) -> String? {
        lock.lock()
        defer { lock.unlock() }
        let dict = loadAllLocked()
        return dict[namespace]?[key]
    }

    public func setItem(namespace: String, key: String, value: String) throws {
        lock.lock()
        defer { lock.unlock() }
        var dict = loadAllLocked()
        var ns = dict[namespace] ?? [:]
        ns[key] = value
        dict[namespace] = ns
        try saveAllLocked(dict)
    }

    public func deleteItem(namespace: String, key: String) throws {
        lock.lock()
        defer { lock.unlock() }
        var dict = loadAllLocked()
        dict[namespace]?.removeValue(forKey: key)
        try saveAllLocked(dict)
    }

    public func listKeys(namespace: String) -> [String] {
        lock.lock()
        defer { lock.unlock() }
        let dict = loadAllLocked()
        return Array((dict[namespace] ?? [:]).keys).sorted()
    }

    private func loadAllLocked() -> [String: [String: String]] {
        if !useSystemKeychain {
            return memoryStore
        }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess,
              let data = item as? Data,
              let decoded = try? JSONDecoder().decode([String: [String: String]].self, from: data) else {
            return [:]
        }
        return decoded
    }

    private func saveAllLocked(_ dict: [String: [String: String]]) throws {
        if !useSystemKeychain {
            memoryStore = dict
            return
        }
        let data = try JSONEncoder().encode(dict)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock,
        ]
        let updateStatus = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if updateStatus == errSecItemNotFound {
            var addQuery = query
            addQuery[kSecValueData as String] = data
            addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
            let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
            if addStatus != errSecSuccess {
                throw NSError(domain: NSOSStatusErrorDomain, code: Int(addStatus))
            }
        } else if updateStatus != errSecSuccess {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(updateStatus))
        }
    }
}
