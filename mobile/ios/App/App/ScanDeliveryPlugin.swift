import BackgroundTasks
import Capacitor
import CryptoKit
import Foundation
import Security

/// A device-only key with a separate service from the web session bridge.
private enum DeliverySlot {
    private static let directory = URL.applicationSupportDirectory.appendingPathComponent("FieldDelivery", isDirectory: true)
    private static let file = directory.appendingPathComponent("pending")
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "com.companionintelligence.scan.delivery",
         kSecAttrAccount as String: "slot"]
    }

    static func remove() {
        // Either removal makes the remaining sealed packet unusable.
        try? FileManager.default.removeItem(at: file)
        SecItemDelete(query as CFDictionary)
    }

    static func read() throws -> FieldDeliveryPacket? {
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }
        var lookup = query
        lookup[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(lookup as CFDictionary, &result) == errSecSuccess,
              let raw = result as? Data, raw.count == 32 else { throw FieldDeliveryPacket.Failure.unavailable }
        return try FieldDeliveryPacket.open(Data(contentsOf: file), key: SymmetricKey(data: raw))
    }

    static func write(_ packet: FieldDeliveryPacket) throws {
        var folder = directory
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        let key = SymmetricKey(size: .bits256)
        let bytes = try packet.sealed(key: key)
        var item = query
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        item[kSecValueData as String] = key.withUnsafeBytes { Data($0) }
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw FieldDeliveryPacket.Failure.unavailable }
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
                    self.finish(retry: true)
                }
            }
            // Foreground transfer may have continued into background execution.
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
        do {
            guard let packet = try DeliverySlot.read() else { throw FieldDeliveryPacket.Failure.unavailable }
            let run = UUID()
            attempt = run
            transfer = try packet.upload { retry in
                self.queue.async {
                    guard self.attempt == run else { return }
                    self.finish(retry: retry)
                }
            }
            transfer?.resume()
        } catch { finish(retry: false) }
    }

    private func finish(retry: Bool) {
        attempt = nil
        transfer?.cancel()
        transfer = nil
        if retry, let job = try? DeliverySlot.read(), job.expires > FieldDeliveryPacket.now {
            // The initial OS request is still pending after a foreground failure.
            if background != nil {
                do { try schedule() }
                catch { DeliverySlot.remove() }
            }
        } else {
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
            DeliverySlot.remove()
        }
        background?.expirationHandler = nil
        background?.setTaskCompleted(success: !retry)
        background = nil
    }

    func stage(_ packet: FieldDeliveryPacket, call: CAPPluginCall) {
        queue.async {
            do {
                let now = FieldDeliveryPacket.now
                guard self.registered, packet.expires > now + 1000, packet.expires <= now + 660000,
                      (try DeliverySlot.read()?.expires ?? 0) <= now else { throw FieldDeliveryPacket.Failure.unavailable }
                self.finish(retry: false)
                do {
                    try DeliverySlot.write(packet)
                    try self.schedule()
                } catch {
                    DeliverySlot.remove()
                    throw error
                }
                self.start()
                call.resolve()
            } catch { call.reject("Background send unavailable. Your capture stays here.") }
        }
    }

    func cancel(id: String? = nil, origin: String? = nil, done: @escaping () -> Void = {}) {
        queue.async {
            defer { done() }
            if let id {
                guard let packet = try? DeliverySlot.read(), packet.id == id, packet.origin == origin else { return }
            }
            self.finish(retry: false)
        }
    }
}

@objc(ScanDeliveryPlugin)
public class ScanDeliveryPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ScanDeliveryPlugin"
    public let jsName = "ScanDelivery"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "stage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelOne", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelAll", returnType: CAPPluginReturnPromise),
    ]

    @objc func stage(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let origin = call.getString("origin"), let grant = call.getString("grant"),
              let expires = call.getInt("expires"), let body = call.getString("body"), body.utf8.count <= 4194304
        else { call.reject("Invalid delivery."); return }
        FieldDispatch.shared.stage(.init(origin: origin, id: id, grant: grant, expires: expires, body: Data(body.utf8)), call: call)
    }

    @objc func cancelAll(_ call: CAPPluginCall) {
        FieldDispatch.shared.cancel { call.resolve() }
    }

    @objc func cancelOne(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let origin = call.getString("origin")
        else { call.reject("Invalid reference."); return }
        FieldDispatch.shared.cancel(id: id, origin: origin) { call.resolve() }
    }
}
