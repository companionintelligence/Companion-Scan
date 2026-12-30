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

    func sealed(key: SymmetricKey) throws -> Data {
        _ = try validate()
        let plain = try JSONEncoder().encode(self)
        guard let bytes = try AES.GCM.seal(plain, using: key, authenticating: Self.context).combined
        else { throw Failure.unavailable }
        return bytes
    }

    static func open(_ bytes: Data, key: SymmetricKey) throws -> Self {
        let box = try AES.GCM.SealedBox(combined: bytes)
        let plain = try AES.GCM.open(box, using: key, authenticating: context)
        let packet = try JSONDecoder().decode(Self.self, from: plain)
        _ = try packet.validate()
        return packet
    }

    /** Return a suspended task. Hold it before resume, so an account change can cancel it.
     * Completion reports transient failure only. A receipt always requires a signed-in check. */
    func upload(policy: FieldDeliveryPolicy = FieldDeliveryPolicy(),
                retry: @escaping @Sendable (Bool) -> Void) throws -> URLSessionUploadTask {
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
            retry(Self.now < expires && (error != nil || status == 408 || status == 429 || status >= 500))
        }
    }
}
