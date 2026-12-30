import Foundation
import CryptoKit
import Security

// Trust only this run's explicit loopback test anchor. No keychain or system trust changes.
final class LoopbackPolicy: FieldDeliveryPolicy, @unchecked Sendable {
    let der: Data
    init(der: Data) { self.der = der }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.host == "127.0.0.1",
              challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              let root = SecCertificateCreateWithData(nil, der as CFData),
              SecTrustSetAnchorCertificates(trust, [root] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil)
        else { completionHandler(.cancelAuthenticationChallenge, nil); return }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
}

@main
struct PacketProcess {
    static func main() throws {
        let folder = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
        let file = folder.appendingPathComponent("slot")
        let key = SymmetricKey(data: Data(base64Encoded: readLine()!)!)
        let generation = UUID(uuidString: readLine()!)!
        if CommandLine.arguments[1] == "stage" {
            let packet = FieldDeliveryPacket(origin: readLine()!, id: readLine()!, grant: readLine()!,
                                             expires: Int(readLine()!)!, body: Data(base64Encoded: readLine()!)!)
            try packet.sealed(key: key, generation: generation).write(to: file, options: .atomic)
            _exit(23)
        }
        let mode = CommandLine.arguments[1]
        let fence = FieldSessionFence(marker: folder.appendingPathComponent("blocked"))
        let login = folder.appendingPathComponent("simulated-keychain")
        switch mode {
        case "failed-logout", "killed-logout":
            try Data("prior".utf8).write(to: login)
            var attempted = false
            let ok = fence.revoke(retire: { false }, erase: {
                if mode == "killed-logout" { _exit(31) }
                attempted = true
                return false
            })
            _exit(!ok && attempted ? 30 : 100)
        case "old-session":
            let prior = try Data(contentsOf: login)
            _exit(fence.blocked && prior == Data("prior".utf8) ? 32 : 100)
        case "login-failed":
            _exit(fence.replace(retire: { true }, write: { false }) ? 100 : 33)
        case "login":
            let ok = fence.replace(retire: { true }, write: {
                do { try Data("replacement".utf8).write(to: login, options: .atomic); return true }
                catch { return false }
            })
            _exit(ok ? 34 : 100)
        case "new-session":
            let replacement = try Data(contentsOf: login)
            _exit(!fence.blocked && replacement == Data("replacement".utf8) ? 35 : 100)
        case "logout":
            let ok = fence.revoke(retire: { true }, erase: {
                do { try FileManager.default.removeItem(at: login); return true }
                catch { return false }
            })
            _exit(ok && !fence.blocked ? 36 : 100)
        default: break
        }
        let storage = FieldDeliveryStorage(file: file, loadKey: {
            if mode == "locked" { throw FieldDeliveryPacket.Failure.unavailable }
            return mode == "lost" ? nil : key
        }, deleteKey: { mode != "both-fail" }, generation: { mode == "signed-out" ? nil : generation })
        if mode == "locked" {
            do { _ = try storage.read(); _exit(100) }
            catch { _exit(21) }
        }
        if mode == "both-fail" || mode == "key-only" {
            let cleared = storage.remove { _ in throw CocoaError(.fileWriteNoPermission) }
            _exit(cleared ? 22 : 24)
        }
        guard let packet = try storage.read() else { _exit(25) }
        guard packet.origin.hasPrefix("https://127.0.0.1:") else { _exit(16) }
        let cookie = HTTPCookie(properties: [.domain:"127.0.0.1", .path:"/", .name:"ambient", .value:"unrelated"])!
        HTTPCookieStorage.shared.setCookie(cookie)
        let policy = try LoopbackPolicy(der: Data(contentsOf: folder.appendingPathComponent("cert.der")))
        let task = try packet.upload(policy: policy) { result in
            HTTPCookieStorage.shared.deleteCookie(cookie)
            switch result {
            case .retry: _exit(12)
            case .accepted: _exit(0)
            case .terminal: _exit(13)
            }
        }
        task.resume()
        dispatchMain()
    }
}
