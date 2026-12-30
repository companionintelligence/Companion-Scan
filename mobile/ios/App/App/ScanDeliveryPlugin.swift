import BackgroundTasks
import Capacitor
import CryptoKit
import Foundation
import Security

/// The transfer key and generation are device-only, separate from the web session bridge.
private enum DeliverySlot {
    static let sessionNames = ["companion-scan-portal-session", "companion-scan-shell-session"]
    private static let directory = URL.applicationSupportDirectory.appendingPathComponent("FieldDelivery", isDirectory: true)
    private static let file = directory.appendingPathComponent("pending")

    private static func query(_ name: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "com.companionintelligence.scan.delivery",
         kSecAttrAccount as String: name]
    }

    static func fence(_ name: String) -> FieldSessionFence? {
        guard let index = sessionNames.firstIndex(of: name) else { return nil }
        let marker = URL.applicationSupportDirectory.appendingPathComponent("ScanSignedOut-\(index)")
        return FieldSessionFence(marker: marker)
    }

    static func delete(_ name: String) -> Bool {
        let status = SecItemDelete(query(name) as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }

    private static func get(_ name: String) throws -> Data? {
        var lookup = query(name)
        lookup[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let raw = result as? Data else { throw FieldDeliveryPacket.Failure.unavailable }
        return raw
    }

    private static func put(_ name: String, _ data: Data) throws {
        var item = query(name)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        item[kSecValueData as String] = data
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw FieldDeliveryPacket.Failure.unavailable }
    }

    /// No bearer is read by this process. Any session change must retire the generation.
    static func generation(create: Bool = false) throws -> UUID? {
        var loggedIn = false
        for name in sessionNames {
            if fence(name)?.blocked == true { continue }
            var session = query(name)
            session[kSecAttrService as String] = "com.companionintelligence.scan.web"
            let status = SecItemCopyMatching(session as CFDictionary, nil)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw FieldDeliveryPacket.Failure.unavailable }
            if status == errSecSuccess { loggedIn = true }
        }
        guard loggedIn else { return nil }
        if let data = try get("generation") {
            if let current = UUID(uuidString: String(decoding: data, as: UTF8.self)) { return current }
            guard create && delete("generation") else { return nil }
        }
        guard create else { return nil }
        let value = UUID()
        try put("generation", Data(value.uuidString.utf8))
        return value
    }

    static let storage = FieldDeliveryStorage(file: file, loadKey: {
        guard let raw = try get("slot"), raw.count == 32 else { return nil }
        return SymmetricKey(data: raw)
    }, deleteKey: { delete("slot") }, generation: { try generation() })

    static func write(_ packet: FieldDeliveryPacket, generation: UUID) throws {
        var folder = directory
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        let key = SymmetricKey(size: .bits256)
        let bytes = try packet.sealed(key: key, generation: generation)
        try put("slot", key.withUnsafeBytes { Data($0) })
        try bytes.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}

/// One serialized slot and one active attempt. The OS receives only the task
/// identifier. Network work always uses the account-bound single-use packet.
final class FieldDispatch: @unchecked Sendable {
    static let shared = FieldDispatch()
    private let identifier = "com.companionintelligence.scan.field-delivery"
    private let queue = DispatchQueue(label: "com.companionintelligence.scan.field-delivery")
    private var registered = false
    private var background: BGTask?
    private var transfer: URLSessionUploadTask?
    private var attempt: UUID?

    func register() {
        registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: queue) { task in
            self.background = task
            task.expirationHandler = {
                self.queue.async {
                    guard self.background === task else { return }
                    self.finish(.retry)
                }
            }
            if self.transfer == nil { self.start() }
        }
    }

    private func schedule() throws {
        let request = BGProcessingTaskRequest(identifier: identifier)
        request.requiresNetworkConnectivity = true
        request.requiresExternalPower = false
        try BGTaskScheduler.shared.submit(request)
    }

    private func start() {
        let packet: FieldDeliveryPacket
        do {
            // Reopen with the current account generation on EVERY wake.
            guard let ready = try DeliverySlot.storage.read() else { finish(.terminal); return }
            packet = ready
        } catch {
            // Protected storage temporarily unavailable. Never infer a different owner.
            finish(.retry)
            return
        }
        do {
            let run = UUID()
            attempt = run
            transfer = try packet.upload { outcome in
                self.queue.async {
                    guard self.attempt == run else { return }
                    self.finish(outcome)
                }
            }
            transfer?.resume()
        } catch { finish(.terminal) }
    }

    @discardableResult private func finish(_ outcome: FieldDeliveryPacket.Outcome) -> Bool {
        attempt = nil
        transfer?.cancel()
        transfer = nil
        var cleared = true
        if outcome == .retry {
            // A scheduled request still exists when a foreground attempt fails.
            if background != nil {
                do { try schedule() }
                catch { cleared = DeliverySlot.storage.remove() }
            }
        } else {
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
            cleared = DeliverySlot.storage.remove()
        }
        background?.expirationHandler = nil
        background?.setTaskCompleted(success: outcome == .accepted)
        background = nil
        return cleared
    }

    private func retire() -> Bool {
        let cleared = finish(.terminal)
        return DeliverySlot.delete("generation") && cleared
    }

    func cancel(_ call: CAPPluginCall) {
        queue.async {
            if self.retire() { call.resolve() }
            else { call.reject("Could not stop the pending transfer. Unlock and try again.") }
        }
    }

    /// Read on the same queue as mutation, including first read after launch.
    func read(_ key: String, call: CAPPluginCall, perform: @escaping () -> Void) {
        guard let fence = DeliverySlot.fence(key) else { perform(); return }
        queue.async {
            if fence.blocked { call.resolve([:]) }
            else { perform() }
        }
    }

    func mutate(_ key: String, removing: Bool, call: CAPPluginCall, perform: @escaping () -> Bool) {
        queue.async {
            let success: Bool
            if let fence = DeliverySlot.fence(key) {
                success = removing
                    ? fence.revoke(retire: self.retire, erase: perform)
                    : fence.replace(retire: self.retire, write: perform)
            } else {
                success = perform()
            }
            if success { call.resolve() }
            else { call.reject("Credential change incomplete. Unlock and try again.") }
        }
    }

    func snapshot(_ call: CAPPluginCall) {
        queue.async {
            guard let value = try? DeliverySlot.generation(create: true) else {
                call.reject("Check sign-in first.")
                return
            }
            call.resolve(["generation": value.uuidString])
        }
    }

    func stage(_ packet: FieldDeliveryPacket, generation: UUID, call: CAPPluginCall) {
        queue.async {
            do {
                let now = FieldDeliveryPacket.now
                guard self.registered, packet.expires > now + 1000, packet.expires <= now + 660000,
                      try DeliverySlot.generation() == generation,
                      (try DeliverySlot.storage.read()?.expires ?? 0) <= now,
                      self.finish(.terminal) else { throw FieldDeliveryPacket.Failure.unavailable }
                do {
                    try DeliverySlot.write(packet, generation: generation)
                    try self.schedule()
                } catch {
                    DeliverySlot.storage.remove()
                    throw error
                }
                self.start()
                call.resolve()
            } catch { call.reject("Background send unavailable. Your capture stays here.") }
        }
    }

    func inspect(_ call: CAPPluginCall, cancel: Bool) {
        guard let id = call.getString("id"), let origin = call.getString("origin")
        else { call.reject("Invalid reference."); return }
        queue.async {
            do {
                let packet = try DeliverySlot.storage.read()
                let matching = packet?.id == id && packet?.origin == origin
                if cancel {
                    if matching && !self.finish(.terminal) { throw FieldDeliveryPacket.Failure.unavailable }
                    call.resolve()
                } else {
                    call.resolve(["pending": matching && (packet?.expires ?? 0) > FieldDeliveryPacket.now])
                }
            } catch { call.reject("Unlock to check the pending send.") }
        }
    }
}

@objc(ScanDeliveryPlugin)
public class ScanDeliveryPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ScanDeliveryPlugin"
    public let jsName = "ScanDelivery"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "generation", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "state", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelOne", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelAll", returnType: CAPPluginReturnPromise),
    ]

    @objc func generation(_ call: CAPPluginCall) { FieldDispatch.shared.snapshot(call) }

    @objc func stage(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let origin = call.getString("origin"), let grant = call.getString("grant"),
              let generation = UUID(uuidString: call.getString("generation") ?? ""),
              let expires = call.getInt("expires"), let body = call.getString("body"), body.utf8.count <= 4194304
        else { call.reject("Invalid delivery."); return }
        FieldDispatch.shared.stage(.init(origin: origin, id: id, grant: grant, expires: expires, body: Data(body.utf8)),
                                   generation: generation, call: call)
    }

    @objc func cancelAll(_ call: CAPPluginCall) {
        FieldDispatch.shared.cancel(call)
    }

    @objc func cancelOne(_ call: CAPPluginCall) { FieldDispatch.shared.inspect(call, cancel: true) }
    @objc func state(_ call: CAPPluginCall) { FieldDispatch.shared.inspect(call, cancel: false) }
}
