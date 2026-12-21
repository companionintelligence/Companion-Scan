import Capacitor
import UIKit

/// The 3D models the app keeps itself when it has no Scan server to send them to (src/ui/kept-models.ts): the scan's
/// GLB, and the room RoomPlan took as JSON, in Documents/scans. They describe a room, so, as the world maps and the
/// splats are, they are left out of iCloud and device backups; the person shares or deletes them.
extension ScanARPlugin {
    /// Adds one base64 part of a file, in order from index 0; the last part puts the file under its name.
    @objc func writeKeptFile(_ call: CAPPluginCall) {
        guard let name = call.getString("name"), KeptModels.isValidName(name),
              let encoded = call.getString("data"), let data = Data(base64Encoded: encoded),
              let index = call.getInt("index"), let last = call.getBool("last") else {
            call.reject("Not a part of a model file.")
            return
        }
        KeptModels.queue.async {
            do {
                try KeptModels.write(data, to: name, first: index == 0, last: last)
                call.resolve()
            } catch {
                DispatchQueue.main.async { [weak self] in self?.reportDiagnostic(.saveFailed) }
                call.reject("The model could not be written: \(error.localizedDescription)")
            }
        }
    }

    /// The kept files: name, size and when each was written.
    @objc func listKeptFiles(_ call: CAPPluginCall) {
        KeptModels.queue.async {
            call.resolve(["files": KeptModels.list()])
        }
    }

    /// Opens the system share sheet with the named files.
    @objc func shareKeptFiles(_ call: CAPPluginCall) {
        let files = (call.getArray("names", String.self) ?? []).compactMap(KeptModels.existingFile)
        guard !files.isEmpty else {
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

    @objc func deleteKeptFiles(_ call: CAPPluginCall) {
        let files = (call.getArray("names", String.self) ?? []).compactMap(KeptModels.existingFile)
        KeptModels.queue.async {
            do {
                for file in files {
                    try FileManager.default.removeItem(at: file)
                }
                call.resolve()
            } catch {
                call.reject("The model could not be deleted: \(error.localizedDescription)")
            }
        }
    }
}

enum KeptModels {
    /// Writes and deletes run here, one at a time.
    static let queue = DispatchQueue(label: "computer.ci.scan.kept-models", qos: .userInitiated)

    static var directory: URL {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("scans", isDirectory: true)
    }

    /// A model (`.glb`) or its room (`.roomplan.json`): letters, digits, dashes and underscores, so it is a file name
    /// and nothing else.
    static func isValidName(_ name: String) -> Bool {
        name.range(of: "^[A-Za-z0-9][A-Za-z0-9_-]*(\\.glb|\\.roomplan\\.json)$", options: .regularExpression) != nil
    }

    static func existingFile(_ name: String) -> URL? {
        guard isValidName(name) else { return nil }
        let file = directory.appendingPathComponent(name)
        return FileManager.default.fileExists(atPath: file.path) ? file : nil
    }

    /// The parts go to `<name>.part`, which no list shows, and the last one renames it, so a file under its name is whole.
    static func write(_ data: Data, to name: String, first: Bool, last: Bool) throws {
        var folder = directory
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        let part = folder.appendingPathComponent(name + ".part")
        if first {
            try data.write(to: part)
        } else {
            let handle = try FileHandle(forWritingTo: part)
            defer { try? handle.close() }
            try handle.seekToEnd()
            try handle.write(contentsOf: data)
        }
        if last {
            let file = folder.appendingPathComponent(name)
            try? FileManager.default.removeItem(at: file)
            try FileManager.default.moveItem(at: part, to: file)
        }
    }

    static func list() -> [[String: Any]] {
        let keys: [URLResourceKey] = [.fileSizeKey, .creationDateKey]
        let files = (try? FileManager.default.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles])) ?? []
        let formatter = ISO8601DateFormatter()
        return files.filter { isValidName($0.lastPathComponent) }.map { file in
            let values = try? file.resourceValues(forKeys: Set(keys))
            return [
                "name": file.lastPathComponent,
                "bytes": values?.fileSize ?? 0,
                "createdAt": formatter.string(from: values?.creationDate ?? Date()),
            ]
        }
    }
}
