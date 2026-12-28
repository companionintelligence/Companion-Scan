import Capacitor
import UIKit

private let modelQueue = DispatchQueue(label: "computer.ci.scan.kept-models", qos: .userInitiated)
private let keptModels = KeptModels(directory: FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("scans", isDirectory: true))

/// The models the app keeps itself without a Scan server (src/ui/kept-models.ts).
extension ScanARPlugin {
    /// For a RoomPlan save both files are staged until the last part of the model arrives.
    @objc func writeKeptFile(_ call: CAPPluginCall) {
        guard let name = call.getString("name"),
              let encoded = call.getString("data"), let data = Data(base64Encoded: encoded),
              let index = call.getInt("index"), let last = call.getBool("last") else {
            call.reject("Not a part of a model file.")
            return
        }
        let paired = call.getBool("paired") ?? false
        modelQueue.async {
            do {
                try keptModels.write(data, to: name, index: index, last: last, paired: paired)
                call.resolve()
            } catch {
                DispatchQueue.main.async { [weak self] in self?.reportDiagnostic(.saveFailed) }
                call.reject("The model could not be written.")
            }
        }
    }

    @objc func listKeptFiles(_ call: CAPPluginCall) {
        modelQueue.async {
            do {
                call.resolve(["files": try keptModels.list()])
            } catch {
                call.reject("The saved models could not be listed.")
            }
        }
    }

    @objc func shareKeptFiles(_ call: CAPPluginCall) {
        let names = call.getArray("names", String.self) ?? []
        modelQueue.async {
            guard let files = try? keptModels.share(names) else {
                call.reject("No such model.")
                return
            }
            DispatchQueue.main.async {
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
    }

    @objc func deleteKeptFiles(_ call: CAPPluginCall) {
        let names = call.getArray("names", String.self) ?? []
        modelQueue.async {
            do {
                try keptModels.delete(names)
                call.resolve()
            } catch {
                call.reject("The model could not be deleted.")
            }
        }
    }
}
