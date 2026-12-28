import Foundation

/// Accessed only on the plugin's serial queue. Existing flat saves stay in place. A new RoomPlan
/// pair is published by moving a whole directory inside scans, so a reader cannot see half a save.
final class KeptModels {
    private let fm = FileManager.default
    private let directory: URL
    private var ready = false
    private var pending: [String: (name: String, index: Int, paired: Bool)] = [:]

    init(directory: URL) {
        self.directory = directory
    }

    private func prepare() throws {
        guard !ready else { return }
        var folder = directory
        try fm.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        // No transaction may resume across a restart. Only discard our own staging paths.
        for name in try fm.contentsOfDirectory(atPath: folder.path) where name.hasPrefix(".writing-") {
            guard (try? stem(String(name.dropFirst(".writing-".count)) + ".glb")) != nil else { continue }
            try fm.removeItem(at: folder.appendingPathComponent(name))
        }
        ready = true
    }

    private func stem(_ name: String) throws -> String {
        guard name.range(of: "^[A-Za-z0-9][A-Za-z0-9_-]{0,179}(\\.glb|\\.roomplan\\.json)\\z",
                         options: .regularExpression) != nil else {
            throw CocoaError(.fileReadInvalidFileName)
        }
        return String(name.prefix { $0 != "." })
    }

    private func paths(_ base: String) -> (model: URL, room: URL, bundle: URL, staging: URL) {
        (directory.appendingPathComponent(base + ".glb"),
         directory.appendingPathComponent(base + ".roomplan.json"),
         directory.appendingPathComponent(base + ".room", isDirectory: true),
         directory.appendingPathComponent(".writing-" + base, isDirectory: true))
    }

    private func append(_ data: Data, to part: URL, index: Int, last: Bool) throws {
        if index == 0 { try Data().write(to: part, options: .withoutOverwriting) }
        let handle = try FileHandle(forWritingTo: part)
        do {
            try handle.seekToEnd()
            try handle.write(contentsOf: data)
            if last { try handle.synchronize() }
            try handle.close()
        } catch {
            try? handle.close()
            throw error
        }
    }

    func write(_ data: Data, to name: String, index: Int, last: Bool, paired: Bool) throws {
        let base = try stem(name)
        let paths = paths(base)
        try prepare()
        if pending[base] == nil {
            guard index == 0, name == (paired ? paths.room : paths.model).lastPathComponent,
                  !fm.fileExists(atPath: paths.bundle.path), !fm.fileExists(atPath: paths.model.path),
                  !fm.fileExists(atPath: paths.room.path) else { throw CocoaError(.fileWriteUnknown) }
            try fm.createDirectory(at: paths.staging, withIntermediateDirectories: false)
            pending[base] = (name, 0, paired)
        }
        do {
            guard let next = pending[base], next.name == name, next.index == index, next.paired == paired,
                  !data.isEmpty, data.count <= 768 * 1024 else { throw CocoaError(.fileWriteUnknown) }
            let part = paths.staging.appendingPathComponent(name)
            try append(data, to: part, index: index, last: last)
            if !last {
                pending[base] = (name, index + 1, paired)
            } else if name == paths.room.lastPathComponent {
                pending[base] = (paths.model.lastPathComponent, 0, true)
            } else {
                if paired {
                    guard isFile(paths.staging.appendingPathComponent(paths.room.lastPathComponent)) else {
                        throw CocoaError(.fileNoSuchFile)
                    }
                    try fm.moveItem(at: paths.staging, to: paths.bundle)
                } else {
                    try fm.moveItem(at: part, to: paths.model)
                    try? fm.removeItem(at: paths.staging)
                }
                pending[base] = nil
            }
        } catch {
            pending[base] = nil
            try? fm.removeItem(at: paths.staging)
            throw error
        }
    }

    /// The bridge always names the model and its optional room, including for legacy flat saves.
    private func baseForRequest(_ names: [String]) throws -> String {
        guard let name = names.first else { throw CocoaError(.fileReadInvalidFileName) }
        let base = try stem(name)
        guard names == [base + ".glb", base + ".roomplan.json"] else { throw CocoaError(.fileReadInvalidFileName) }
        return base
    }

    private func files(_ base: String) -> [URL] {
        let paths = paths(base)
        if fm.fileExists(atPath: paths.bundle.path) {
            let pair = [paths.model, paths.room].map { paths.bundle.appendingPathComponent($0.lastPathComponent) }
            return pair.allSatisfy(isFile) ? pair : []
        }
        guard isFile(paths.model) else { return [] }
        return isFile(paths.room) ? [paths.model, paths.room] : [paths.model]
    }

    private func isFile(_ url: URL) -> Bool {
        (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
    }

    func share(_ names: [String]) throws -> [URL] {
        try prepare()
        let result = try files(baseForRequest(names))
        guard !result.isEmpty else { throw CocoaError(.fileNoSuchFile) }
        return result
    }

    func delete(_ names: [String]) throws {
        try prepare()
        let base = try baseForRequest(names)
        let paths = paths(base)
        pending[base] = nil
        if fm.fileExists(atPath: paths.staging.path) { try fm.removeItem(at: paths.staging) }
        if fm.fileExists(atPath: paths.bundle.path) {
            // A restart during removal must not leave a shareable part of a deleted pair.
            try fm.moveItem(at: paths.bundle, to: paths.staging)
            try fm.removeItem(at: paths.staging)
        } else {
            for file in [paths.model, paths.room] where isFile(file) { try fm.removeItem(at: file) }
        }
    }

    func list() throws -> [[String: Any]] {
        try prepare()
        let names = try fm.contentsOfDirectory(atPath: directory.path)
        let formatter = ISO8601DateFormatter()
        var result = [[String: Any]]()
        for name in names where name.hasSuffix(".glb") || name.hasSuffix(".room") {
            let model = name.hasSuffix(".glb") ? name : String(name.dropLast(5)) + ".glb"
            guard let base = try? stem(model) else { continue }
            for file in files(base) {
                let values = try file.resourceValues(forKeys: [.fileSizeKey, .creationDateKey])
                result.append([
                    "name": file.lastPathComponent,
                    "bytes": values.fileSize ?? 0,
                    "createdAt": formatter.string(from: values.creationDate ?? Date()),
                ])
            }
        }
        return result
    }
}
