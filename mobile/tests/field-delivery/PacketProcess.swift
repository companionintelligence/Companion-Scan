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
        if CommandLine.arguments[1] == "stage" {
            let packet = FieldDeliveryPacket(origin: readLine()!, id: readLine()!, grant: readLine()!,
                                             expires: Int(readLine()!)!, body: Data(base64Encoded: readLine()!)!)
            try packet.sealed(key: key).write(to: file, options: .atomic)
            _exit(23)
        }
        let packet = try FieldDeliveryPacket.open(Data(contentsOf: file), key: key)
        guard packet.origin.hasPrefix("https://127.0.0.1:") else { _exit(16) }
        let cookie = HTTPCookie(properties: [.domain:"127.0.0.1", .path:"/", .name:"ambient", .value:"unrelated"])!
        HTTPCookieStorage.shared.setCookie(cookie)
        let policy = try LoopbackPolicy(der: Data(contentsOf: folder.appendingPathComponent("cert.der")))
        let task = try packet.upload(policy: policy) { retry in
            HTTPCookieStorage.shared.deleteCookie(cookie)
            _exit(retry ? 12 : 0)
        }
        task.resume()
        dispatchMain()
    }
}
