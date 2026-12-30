import Capacitor
import Foundation
import UIKit

/// Capacitor finds npm plugins from the generated config. Register app-local plugins here.
class ScanBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(ScanARPlugin())
        bridge?.registerPluginInstance(ScanKeychainPlugin())
        bridge?.registerPluginInstance(ScanDeliveryPlugin())
        bridge?.registerPluginInstance(ScanExportPlugin())
    }

    /// iPadOS puts its window buttons over the top left corner of this iPhone app, on top of the page's own controls.
    /// Lowering the safe area moves everything that starts at env(safe-area-inset-top) below them. The window's insets
    /// do not include this controller's addition, so the answer does not grow. An iPhone has no such buttons: its
    /// corner adaptation would only answer for the rounded screen.
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        guard #available(iOS 26.0, *), UIDevice.current.model.hasPrefix("iPad"), let window = view.window else { return }
        let clear = window.edgeInsets(for: .safeArea(cornerAdaptation: .vertical)).top
        let extra = max(0, clear - window.safeAreaInsets.top)
        if abs(additionalSafeAreaInsets.top - extra) > 0.5 { additionalSafeAreaInsets.top = extra }
    }

    /// Portrait only. The native camera view is fitted to the portrait overlay rect, and a rotation
    /// mid-scan would change the frame under the overlay.
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        .portrait
    }
}

/// Give Capacitor Share a local file URL for a file to share (src/shared/save-file.ts). The share sheet can read the
/// file after prepare returns. The next export clears directories older than a day.
@objc(ScanExportPlugin)
public class ScanExportPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ScanExportPlugin"
    public let jsName = "ScanExport"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "prepare", returnType: CAPPluginReturnPromise)]

    private let queue = DispatchQueue(label: "com.companionintelligence.scan.simulation-exports", qos: .userInitiated)
    private static let maxBytes = 32 * 1024 * 1024

    @objc func prepare(_ call: CAPPluginCall) {
        guard let name = call.getString("name"), name.utf8.count <= 188,
              name.range(of: #"\A[A-Za-z0-9_-]{1,180}\.(glb|json|geojson|las|svg|ifc|dxf|ply|sog|zip|md)\z"#, options: .regularExpression) != nil,
              let encoded = call.getString("base64") else {
            call.reject("Invalid export.")
            return
        }
        queue.async {
            guard !encoded.isEmpty, encoded.utf8.count <= ((Self.maxBytes + 2) / 3) * 4,
                  let bytes = Data(base64Encoded: encoded), !bytes.isEmpty, bytes.count <= Self.maxBytes,
                  encoded.utf8.count == ((bytes.count + 2) / 3) * 4,
                  // Validate the final quartet's padding without building another 44 MB string.
                  encoded.hasSuffix(bytes.suffix((bytes.count - 1) % 3 + 1).base64EncodedString()) else {
                call.reject("Expected a nonempty Base64 export of at most 32 MiB.")
                return
            }
            do {
                let files = FileManager.default
                let caches = try files.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                let root = caches.appendingPathComponent("ScanSimulationExports", isDirectory: true)
                try files.createDirectory(at: root, withIntermediateDirectories: true)
                Self.removeStaleExports(in: root, files: files)
                let folder = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
                try files.createDirectory(at: folder, withIntermediateDirectories: false)
                let file = folder.appendingPathComponent(name)
                do {
                    try bytes.write(to: file, options: .withoutOverwriting)
                } catch {
                    try? files.removeItem(at: folder)
                    throw error
                }
                call.resolve(["uri": file.absoluteString])
            } catch {
                call.reject("The file could not be prepared for sharing.")
            }
        }
    }

    private static func removeStaleExports(in root: URL, files: FileManager) {
        let keys: Set<URLResourceKey> = [.creationDateKey, .isDirectoryKey, .isSymbolicLinkKey]
        let cutoff = Date().addingTimeInterval(-24 * 60 * 60)
        guard let items = try? files.contentsOfDirectory(at: root, includingPropertiesForKeys: Array(keys)) else { return }
        for item in items where UUID(uuidString: item.lastPathComponent) != nil {
            guard let info = try? item.resourceValues(forKeys: keys),
                  info.isDirectory == true, info.isSymbolicLink == false,
                  let created = info.creationDate, created < cutoff else { continue }
            try? files.removeItem(at: item)
        }
    }
}
