import Foundation
import CryptoKit

// Background URLSession follows redirects without consulting the delegate.
// Use a bounded ephemeral session in the app or a processing task instead.
class FieldDeliveryPolicy: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

struct FieldDeliveryPacket: Codable {
    enum Failure: Error { case unavailable }
    enum Outcome { case accepted, retry, terminal }
    let origin: String
    let id: String
    let grant: String
    let expires: Int
    let body: Data
    static var now: Int { Int(Date().timeIntervalSince1970 * 1000) }
    private static let context = Data("Scan/QuickCapture/v1".utf8)

    func validate() throws -> URL {
        guard origin.utf8.count <= 512, let parts = URLComponents(string: origin),
              parts.scheme == "https", !((parts.host ?? "").isEmpty),
              parts.user == nil, parts.password == nil, parts.path.isEmpty,
              parts.query == nil, parts.fragment == nil, parts.url?.absoluteString == origin,
              (1...65535).contains(parts.port ?? 443),
              grant.utf8.count == 64, grant.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              UUID(uuidString: id) != nil, (1...4194304).contains(body.count),
              let url = URL(string: origin + "/api/scan/observation-delivery")
        else { throw Failure.unavailable }
        return url
    }

    func sealed(key: SymmetricKey, generation: UUID) throws -> Data {
        _ = try validate()
        let plain = try JSONEncoder().encode(self)
        guard let bytes = try AES.GCM.seal(plain, using: key, authenticating: Self.context + Data(generation.uuidString.utf8)).combined
        else { throw Failure.unavailable }
        return bytes
    }

    static func open(_ bytes: Data, key: SymmetricKey, generation: UUID) throws -> Self {
        let box = try AES.GCM.SealedBox(combined: bytes)
        let plain = try AES.GCM.open(box, using: key, authenticating: context + Data(generation.uuidString.utf8))
        let packet = try JSONDecoder().decode(Self.self, from: plain)
        _ = try packet.validate()
        return packet
    }

    /** Return a suspended task. Hold it before resume, so an account change can cancel it.
     * Only a 204 completes the OS task successfully. A receipt always requires a signed-in check. */
    func upload(policy: FieldDeliveryPolicy = FieldDeliveryPolicy(),
                completion: @escaping @Sendable (Outcome) -> Void) throws -> URLSessionUploadTask {
        var request = URLRequest(url: try validate())
        let left = expires - Self.now
        guard left > 0 && left <= 660000 else { throw Failure.unavailable }
        request.httpMethod = "POST"
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(grant, forHTTPHeaderField: "X-Scan-Delivery")
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 15
        config.timeoutIntervalForResource = min(30, Double(left) / 1000)
        let session = URLSession(configuration: config, delegate: policy, delegateQueue: nil)
        return session.uploadTask(with: request, from: body) { _, response, error in
            session.finishTasksAndInvalidate()
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if error == nil && status == 204 { completion(.accepted) }
            else if Self.now < expires && (error != nil || status == 408 || status == 429 || status >= 500) {
                completion(.retry)
            } else { completion(.terminal) }
        }
    }
}

/// The encrypted file and device key are independent. Purge unusable packets,
/// but keep temporarily inaccessible data until protected storage is available.
struct FieldDeliveryStorage {
    let file: URL
    let loadKey: () throws -> SymmetricKey?
    let deleteKey: () -> Bool
    let generation: () throws -> UUID?

    @discardableResult func remove(unlink: (URL) throws -> Void = FileManager.default.removeItem(at:)) -> Bool {
        let gone: Bool
        do { try unlink(file); gone = true }
        catch let error as CocoaError where error.code == .fileNoSuchFile { gone = true }
        catch { gone = false }
        let keyGone = deleteKey()
        return gone || keyGone
    }

    func read() throws -> FieldDeliveryPacket? {
        let bytes: Data
        do { bytes = try Data(contentsOf: file) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile { return nil }
        // Errors (e.g. device still locked) propagate. Only positive evidence
        // of permanent key loss, corruption or generation change permits purge.
        if let key = try loadKey(), let current = try generation(),
           let packet = try? FieldDeliveryPacket.open(bytes, key: key, generation: current) {
            return packet
        }
        guard remove() else { throw FieldDeliveryPacket.Failure.unavailable }
        return nil
    }
}

/// A crash between signing out and erasing the Keychain must not turn the
/// next cold launch into an automatic sign-in. Only a fixed byte is stored,
/// never the account, server, token, grant, or scan. Reads fail closed.
struct FieldSessionFence {
    let marker: URL

    var blocked: Bool {
        do { _ = try Data(contentsOf: marker); return true }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile { return false }
        catch { return true }
    }

    private func clear() -> Bool {
        do { try FileManager.default.removeItem(at: marker); return true }
        catch let error as CocoaError where error.code == .fileNoSuchFile { return true }
        catch { return false }
    }

    func revoke(retire: () -> Bool, erase: () -> Bool) -> Bool {
        // Persist the intent first. Even if the filesystem is unavailable,
        // attempt BOTH native cancellation and Keychain removal.
        do {
            try FileManager.default.createDirectory(at: marker.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data([1]).write(to: marker, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } catch { /* Independent Keychain deletion is still possible. */ }
        let stopped = retire()
        let removed = erase()
        return stopped && removed && clear()
    }

    func replace(retire: () -> Bool, write: () -> Bool) -> Bool {
        // Never clear a failed-logout marker on a failed or interrupted login.
        retire() && write() && clear()
    }
}
