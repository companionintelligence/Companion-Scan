import Capacitor
import SplatSolve
import UIKit

/// The on-device splat solve (mobile/ios/SplatKit, SplatSolve): guided capture and 3D Gaussian splat training on this
/// phone, full screen over the web view. It runs its own ARKit session, so it opens only while no scan runs and the geo
/// view is closed, and the geo view does not open while it is up.
///
/// Nothing it captures or makes leaves the phone: the splats are in Documents/splats, left out of backups, and go
/// elsewhere only when the person shares them. The web side (src/ar/splat-solve.ts) shows them in the editor.
extension ScanARPlugin {
    /// Whether this phone can train splats (SplatSolve needs an A14 chip or newer).
    static var canSolveSplats: Bool { SplatSolveSupport.isSupported }

    /// Presents the splat solve. Resolves once it is shown. When it closes, `splatSolveClosed` carries the splat to
    /// show (`splatId`), if the person made or picked one.
    @objc func openSplatSolve(_ call: CAPPluginCall) {
        guard SplatSolveSupport.isSupported else {
            call.reject(SplatSolveSupport.unsupportedReason)
            return
        }
        DispatchQueue.main.async { [self] in
            // A scan the page is still ending is waited for, not refused (afterSessionEnds).
            self.afterSessionEnds(call) {
                guard !self.isScanRunning else {
                    call.reject("Stop the scan before making a splat: ARKit runs one session at a time.")
                    return
                }
                guard !self.isGeoViewOpen else {
                    call.reject("Close the geo view before making a splat: ARKit runs one session at a time.")
                    return
                }
                guard self.splatSolve == nil else {
                    call.reject("The splat capture is already open.")
                    return
                }
                guard let presenter = self.bridge?.viewController else {
                    call.reject("The app has no view controller to show the splat capture from.")
                    return
                }
                // UIKit would refuse to present over another screen, and never say so.
                guard presenter.presentedViewController == nil else {
                    call.reject("Close what is open over the app before making a splat.")
                    return
                }
                let controller = SplatSolveViewController { [weak self] outcome in
                    self?.splatSolve = nil
                    var data: [String: Any] = [:]
                    if case .view(let splatID) = outcome { data["splatId"] = splatID }
                    // Kept until a listener takes it, in case iOS reloaded the web view during a long solve.
                    self?.notifyListeners("splatSolveClosed", data: data, retainUntilConsumed: true)
                }
                self.splatSolve = controller
                presenter.present(controller, animated: true) {
                    call.resolve()
                }
            }
        }
    }

    /// Closes the splat solve if it is open; a solve it was running keeps its captured frames for later. Resolves
    /// either way.
    @objc func closeSplatSolve(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let controller = self.splatSolve as? SplatSolveViewController else {
                call.resolve()
                return
            }
            controller.close {
                call.resolve()
            }
        }
    }

    /// The splats on this phone, newest first.
    @objc func listSplats(_ call: CAPPluginCall) {
        DispatchQueue.global(qos: .userInitiated).async {
            let store = SplatStore()
            call.resolve(["splats": store.list().map { ScanARPlugin.splatObject($0, in: store) }])
        }
    }

    /// Opens the system share sheet with one splat's PLY and SPZ.
    @objc func shareSplat(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), SplatStore.isValidID(id) else {
            call.reject("No such splat.")
            return
        }
        DispatchQueue.main.async {
            let files = SplatStore().shareFiles(id: id)
            guard !files.isEmpty else {
                call.reject("No such splat.")
                return
            }
            guard let presenter = self.bridge?.viewController, presenter.presentedViewController == nil else {
                call.reject("The share sheet cannot open over another screen.")
                return
            }
            let sheet = UIActivityViewController(activityItems: files, applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = presenter.view
            sheet.popoverPresentationController?.sourceRect =
                CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.maxY - 40, width: 0, height: 0)
            presenter.present(sheet, animated: true) {
                call.resolve()
            }
        }
    }

    /// A splat as the web side reads it (NativeSplat in src/ar/native-bridge.ts). The file paths are absolute, for
    /// Capacitor.convertFileSrc; they change when iOS moves the app's container, so they are not for storing.
    private static func splatObject(_ record: SplatRecord, in store: SplatStore) -> [String: Any] {
        var object: [String: Any] = [
            "id": record.id,
            "createdAt": ISO8601DateFormatter().string(from: record.createdAt),
            "spzPath": store.file(record, record.spzFile).path,
            "plyPath": store.file(record, record.plyFile).path,
            "gaussianCount": record.gaussianCount,
            "backgroundSplatCount": record.backgroundSplatCount,
            "frameCount": record.frameCount,
            "iterations": record.iterations,
            "durationSeconds": record.durationSeconds,
            "sizeBytes": Int(store.size(id: record.id)),
            "center": record.center.map(Double.init),
            "radius": Double(record.radius),
        ]
        if let viewFrom = record.viewFrom {
            object["viewFrom"] = viewFrom.map(Double.init)
        }
        return object
    }
}
