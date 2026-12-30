import Capacitor
import Foundation
import Security

/// The ScanKeychain plugin: where the web app keeps its Companion session on iOS, in place of the web view's storage
/// (A-03). The web side is src/shared/shell-session-store.ts; keep the method names in step with it.
///
/// Each value is a generic password of this app's service, under the key the web side names. It is readable after the
/// phone's first unlock since it started, so a session survives a locked phone, and it is bound to this phone
/// (`ThisDeviceOnly`, never synced through iCloud Keychain). A backup carries the item only encrypted to this phone, so
/// a backup restored to another iPhone holds no usable session and the app there asks the person to sign in; restored to
/// this same phone, the session comes back. The web view's own storage (localStorage, and the IndexedDB upload queue) is
/// backed up as usual, and holds no token.
///
/// A Keychain item outlives the app: deleting the app leaves it. The web side therefore keeps the server that issued the
/// session beside it, and drops a session it reads back for any other server.
///
/// The mobile-build workflow compiles this file when it is run by hand (workflow_dispatch). The Keychain itself answers
/// only on a device or a simulator, so verify a sign-in there before relying on it.
@objc(ScanKeychainPlugin)
public class ScanKeychainPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ScanKeychainPlugin"
    public let jsName = "ScanKeychain"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
    ]

    /// The Keychain service every value of this plugin is filed under.
    private static let service = "com.companionintelligence.scan.web"
    /// What a key may be made of: the web side's own names, never anything stranger.
    private static let keyCharacters = CharacterSet(
        charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-"
    )
    /// The most a value may hold. A session and its server are a few hundred bytes.
    private static let maxValueBytes = 16 * 1024

    /// The call's key, or nil when it has none of the shape above, 1 to 128 characters.
    private func validKey(_ call: CAPPluginCall) -> String? {
        guard let name = call.getString("key"), (1...128).contains(name.count) else { return nil }
        return name.unicodeScalars.allSatisfy { Self.keyCharacters.contains($0) } ? name : nil
    }

    /// The query that finds the value under `key`, and nothing else.
    private func query(_ key: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.service,
            kSecAttrAccount as String: key,
        ]
    }

    /// The value under `key` as `{ value }`, or `{}` when there is none.
    @objc func get(_ call: CAPPluginCall) {
        guard let key = validKey(call) else {
            call.reject("A Keychain key is 1 to 128 letters, digits, '.', '_' or '-'.")
            return
        }
        var item = query(key)
        item[kSecReturnData as String] = true
        item[kSecMatchLimit as String] = kSecMatchLimitOne
        var found: AnyObject?
        let status = SecItemCopyMatching(item as CFDictionary, &found)
        if status == errSecItemNotFound {
            call.resolve([:])
            return
        }
        guard status == errSecSuccess, let data = found as? Data, let value = String(data: data, encoding: .utf8) else {
            call.reject("The Keychain could not be read (\(status)).")
            return
        }
        call.resolve(["value": value])
    }

    /// Keeps `value` under `key`, in place of what was there.
    @objc func set(_ call: CAPPluginCall) {
        guard let key = validKey(call) else {
            call.reject("A Keychain key is 1 to 128 letters, digits, '.', '_' or '-'.")
            return
        }
        guard let value = call.getString("value"), let data = value.data(using: .utf8), data.count <= Self.maxValueBytes else {
            call.reject("A Keychain value is text of at most \(Self.maxValueBytes) bytes.")
            return
        }
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        FieldDispatch.shared.mutate(key, call: call) { [self] in
            var status = SecItemUpdate(query(key) as CFDictionary, attributes as CFDictionary)
            if status == errSecItemNotFound {
                let item = query(key).merging(attributes) { _, new in new }
                status = SecItemAdd(item as CFDictionary, nil)
            }
            guard status == errSecSuccess else {
                call.reject("The Keychain could not be written (\(status)).")
                return
            }
            call.resolve()
        }
    }

    /// Removes the value under `key`. There being none is not an error.
    @objc func remove(_ call: CAPPluginCall) {
        guard let key = validKey(call) else {
            call.reject("A Keychain key is 1 to 128 letters, digits, '.', '_' or '-'.")
            return
        }
        FieldDispatch.shared.mutate(key, call: call) { [self] in
            let status = SecItemDelete(query(key) as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else {
                call.reject("The Keychain could not be cleared (\(status)).")
                return
            }
            call.resolve()
        }
    }
}
